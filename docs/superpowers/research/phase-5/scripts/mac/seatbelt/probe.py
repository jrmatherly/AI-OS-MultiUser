import http.server,threading,subprocess,os
P=os.path.expanduser('~/.p6b');R=os.path.realpath(P+'/root');H0=os.path.expanduser('~')
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(s): s.server.n+=1; s.send_response(200); s.end_headers(); s.wfile.write(b'hit')
    def log_message(s,*a): pass
def srv():
    x=http.server.ThreadingHTTPServer(('127.0.0.1',0),H); x.n=0; threading.Thread(target=x.serve_forever,daemon=True).start(); return x
a,b=srv(),srv(); open(R+'/own','w').write('own file')
def curl(url):
    r=subprocess.run(['/usr/bin/sandbox-exec','-f',P+'/claude.sb','-D','BIN=/usr/bin/curl','-D','ROOT='+R,'-D','PORT=%d'%a.server_port,'/usr/bin/curl','-sS','-m','5',url],capture_output=True,text=True); return r.returncode,(r.stdout+r.stderr).strip()[:90]
print('meter port', curl('http://127.0.0.1:%d/'%a.server_port)); print('other local port', curl('http://127.0.0.1:%d/'%b.server_port),'hits',b.n)
print('internet by address', curl('http://1.1.1.1/')); print('internet by name', curl('https://example.com/'))
for f in [R+'/own',H0+'/.zshrc',H0+'/.p6b/claude.sb','/private/etc/hosts']: print('file',f.replace(H0,'~'), curl('file://'+f))
