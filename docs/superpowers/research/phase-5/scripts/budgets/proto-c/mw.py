# Throwaway prototype: a budget middleware for OpenShell 0.1.11 (HTTP hooks).
# Counts Anthropic usage per sandbox_id from the SSE response, denies the next request over the limit.
import json, os, sys, threading, time
from concurrent import futures
import grpc
import supervisor_middleware_pb2 as pb
import supervisor_middleware_pb2_grpc as rpc
import extension_pb2 as ext

HERE = os.path.dirname(os.path.abspath(__file__))
LOG = open(os.path.join(HERE, "mw.log"), "a", buffering=1)
usage = {}  # sandbox_id -> {"in": n, "out": n, "requests": n}
lock = threading.Lock()


def log(**kv):
    kv["t"] = round(time.time(), 4)
    LOG.write(json.dumps(kv) + "\n")


def limit():
    try:
        return int(open(os.path.join(HERE, "limit")).read().strip())
    except Exception:
        return None


def ctx_of(c):
    return {"sandbox_id": c.sandbox_id, "sandbox": c.sandbox, "request_id": c.request_id,
            "process": c.originating_process.binary}


class Svc(rpc.SupervisorMiddlewareServicer, rpc.HttpHooksServicer):
    def Describe(self, req, ctx):
        log(ev="describe", peer=req.gateway.implementation_name, peer_version=req.gateway.implementation_version,
            caps=list(req.gateway.supported_capabilities))
        B = pb.MiddlewareBinding
        return pb.MiddlewareManifest(
            name="aios/budget-proto",
            bindings=[
                B(operation=pb.SUPERVISOR_MIDDLEWARE_OPERATION_HTTP_REQUEST,
                  phase=pb.SUPERVISOR_MIDDLEWARE_PHASE_PRE_CREDENTIALS, max_payload_bytes=0),
                B(operation=pb.SUPERVISOR_MIDDLEWARE_OPERATION_HTTP_RESPONSE,
                  phase=pb.SUPERVISOR_MIDDLEWARE_PHASE_PRE_RETURN, max_payload_bytes=65536),
            ],
            extension=ext.PeerMetadata(
                protocol_version=ext.ProtocolVersion(major=1, minor=0),
                implementation_name="aios/budget-proto", implementation_version="0.0.1",
                supported_capabilities=["openshell.supervisor-middleware.contract",
                                        "openshell.supervisor-middleware.http-hooks"],
                required_capabilities=["openshell.supervisor-middleware.http-hooks"]),
        )

    def ValidateConfig(self, req, ctx):
        log(ev="validate", name=req.middleware_name)
        return pb.ValidateConfigResponse(valid=True)

    def EvaluateHttpRequestHook(self, it, ctx):
        for ev in it:
            if ev.WhichOneof("event") != "preflight":
                continue
            p = ev.preflight
            c = ctx_of(p.context)
            tgt = p.request.target
            hdrs = {h.name: h.value for h in p.request.headers}
            lim = limit()
            with lock:
                u = usage.setdefault(c["sandbox_id"], {"in": 0, "out": 0, "requests": 0})
                spent = u["in"] + u["out"]
                over = lim is not None and spent >= lim
                if not over:
                    u["requests"] += 1
            log(ev="request", **c, method=tgt.method, host=tgt.host, port=tgt.port, path=tgt.path,
                turn=hdrs.get("x-aios-turn"), header_names=sorted(hdrs), spent=spent, limit=lim, deny=over)
            if over:
                yield pb.HttpRequestHookResult(deny=pb.HttpDenial(
                    diagnostics=pb.MiddlewareDiagnostics(reason_code="budget_exceeded", reason="over limit")))
            else:
                yield pb.HttpRequestHookResult(preflight_result=pb.HttpPreflightResult(
                    continue_without_body=pb.HttpContinue()))
            return

    def EvaluateHttpResponseHook(self, it, ctx):
        c, buf, kind, t0, n = None, b"", None, time.time(), 0
        for ev in it:
            k = ev.WhichOneof("event")
            if k == "preflight":
                p = ev.preflight
                c = ctx_of(p.context)
                hdrs = {h.name: h.value for h in p.response.headers}
                kind = hdrs.get("content-type", "")
                duplex = pb.HTTP_BODY_MODE_DUPLEX in p.permitted_body_modes
                log(ev="response", **c, status=p.response.status_code, content_type=kind,
                    content_encoding=hdrs.get("content-encoding"), duplex=duplex,
                    unavailable=[(m.mode, m.reason) for m in p.unavailable_body_modes])
                if not duplex:
                    yield pb.HttpResponseHookResult(preflight_result=pb.HttpPreflightResult(
                        continue_without_body=pb.HttpContinue()))
                    return
                yield pb.HttpResponseHookResult(preflight_result=pb.HttpPreflightResult(
                    inspect=pb.HttpInspect(duplex=pb.HttpDuplexMode())))
            elif k == "begin":
                yield pb.HttpResponseHookResult(output_start=pb.HttpOutputStart())
            elif k == "input_chunk":
                d = ev.input_chunk.data
                n += 1
                log(ev="chunk", request_id=c["request_id"], n=n, bytes=len(d), ms=round((time.time() - t0) * 1000))
                buf += d
                yield pb.HttpResponseHookResult(output_chunk=pb.HttpOutputChunk(data=d))
            elif k == "input_end":
                tin, tout = count(buf, kind)
                with lock:
                    u = usage.setdefault(c["sandbox_id"], {"in": 0, "out": 0, "requests": 0})
                    u["in"] += tin
                    u["out"] += tout
                    total = dict(u)
                log(ev="counted", **c, input_tokens=tin, output_tokens=tout, total=total)
                yield pb.HttpResponseHookResult(finish=pb.HttpFinish())
                return
            elif k == "session_end":
                log(ev="session_end", reason=ev.session_end.reason)
                return


def count(buf, kind):
    tin = tout = 0
    text = buf.decode("utf-8", "replace")
    if "event-stream" in kind:
        for block in text.split("\n\n"):
            for line in block.splitlines():
                if not line.startswith("data:"):
                    continue
                try:
                    d = json.loads(line[5:])
                except Exception:
                    continue
                if d.get("type") == "message_start":
                    u = d["message"].get("usage", {})
                    tin += u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + u.get("cache_read_input_tokens", 0)
                elif d.get("type") == "message_delta":
                    tout = d.get("usage", {}).get("output_tokens", tout)
    else:
        try:
            u = json.loads(text).get("usage", {})
            tin, tout = u.get("input_tokens", 0), u.get("output_tokens", 0)
        except Exception:
            pass
    return tin, tout


if __name__ == "__main__":
    port = int(sys.argv[1])
    s = grpc.server(futures.ThreadPoolExecutor(max_workers=64))
    svc = Svc()
    rpc.add_SupervisorMiddlewareServicer_to_server(svc, s)
    rpc.add_HttpHooksServicer_to_server(svc, s)
    s.add_insecure_port(f"0.0.0.0:{port}")
    s.start()
    log(ev="listening", port=port)
    s.wait_for_termination()
