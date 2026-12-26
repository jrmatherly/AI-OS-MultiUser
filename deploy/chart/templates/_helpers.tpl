{{/* <release>-aios, or the release name when it already says aios. */}}
{{- define "aios.name" -}}
{{- if contains "aios" .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-aios" .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "aios.selectorLabels" -}}
app.kubernetes.io/name: aios
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "aios.labels" -}}
{{ include "aios.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{- define "aios.image" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else -}}
{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end -}}
{{- end -}}

{{/* publicUrl, refused unless https or http on a local host: the server's isSecureUrl rule, so the mistake fails here and not at start. */}}
{{- define "aios.publicUrl" -}}
{{- $url := required "publicUrl is required" .Values.publicUrl -}}
{{- $u := urlParse $url -}}
{{- if not $u.hostname -}}
{{- fail (printf "publicUrl has no host: %s. Write it as https://<name>" $url) -}}
{{- end -}}
{{- $local := and (eq $u.scheme "http") (has $u.hostname (list "localhost" "127.0.0.1" "::1")) -}}
{{- if not (or (eq $u.scheme "https") $local) -}}
{{- fail (printf "publicUrl must be https unless its host is localhost, 127.0.0.1 or [::1]: %s" $url) -}}
{{- end -}}
{{- $url -}}
{{- end -}}

{{/*
What both containers get. The migration checks the same settings as the server,
so a setting given to one container alone would fail the other.
*/}}
{{- define "aios.env.shared" -}}
- name: PUBLIC_URL
  value: {{ include "aios.publicUrl" . | quote }}
- name: DATABASE_URL_FILE
  value: /run/secrets/app/app_database_url
- name: AUTH_DATABASE_URL_FILE
  value: /run/secrets/app/auth_database_url
- name: BETTER_AUTH_SECRETS_FILE
  value: /run/secrets/app/auth_secrets
{{- range $name, $value := .Values.env }}
{{- if or $.Values.assistant.enabled (not (hasPrefix "ASSISTANT_" $name)) }}
- name: {{ $name }}
  value: {{ $value | toString | quote }}
{{- end }}
{{- end }}
{{- if .Values.secrets.bootstrap }}
- name: BOOTSTRAP_ADMIN_EMAIL_FILE
  value: /run/secrets/bootstrap/bootstrap_admin_email
- name: BOOTSTRAP_ADMIN_PASSWORD_FILE
  value: /run/secrets/bootstrap/bootstrap_admin_password
{{- end }}
{{- if .Values.secrets.oidc }}
- name: AUTH_OIDC_PROVIDERS_FILE
  value: /run/secrets/oidc/auth_oidc_providers
{{- end }}
{{- if .Values.secrets.saml }}
- name: AUTH_SAML_PROVIDERS_FILE
  value: /run/secrets/saml/auth_saml_providers
{{- end }}
{{- if .Values.secrets.scim }}
- name: AUTH_SCIM_TOKENS_FILE
  value: /run/secrets/scim/auth_scim_tokens
{{- end }}
{{- if .Values.secrets.smtp }}
- name: SMTP_URL_FILE
  value: /run/secrets/smtp/smtp_url
{{- end }}
{{- end -}}

{{- define "aios.volumeMounts.shared" -}}
- name: app
  mountPath: /run/secrets/app
  readOnly: true
{{- range list "bootstrap" "oidc" "saml" "scim" "smtp" }}
{{- if index $.Values.secrets . }}
- name: {{ . }}
  mountPath: /run/secrets/{{ . }}
  readOnly: true
{{- end }}
{{- end }}
{{- end -}}

{{/* On, every required value. Off, all of them, so the switch alone turns a working install off, or no assistant value at all. */}}
{{- define "aios.assistant.required" -}}
{{- $a := .Values.assistant -}}
{{- $required := list
  (list "secrets.assistant" .Values.secrets.assistant "the name of a Secret you created, with keys assistant_model_key and assistant_meter_key")
  (list "assistant.image" $a.image "the sandbox image you built, with a tag or a digest")
  (list "assistant.model" $a.model "the model's name")
  (list "assistant.openshell.url" $a.openshell.url "the https address of OpenShell's gateway")
  (list "assistant.openshell.tlsSecretName" $a.openshell.tlsSecretName "the name of a Secret you created, with keys ca.crt, tls.crt and tls.key")
  (list "assistant.meter.tlsSecretName" $a.meter.tlsSecretName "the name of a kubernetes.io/tls Secret you created") -}}
{{- $from := list "assistant.meter.from" $a.meter.from "the NetworkPolicy peers that reach the meter, which are OpenShell's supervisor pods" -}}
{{- if .Values.networkPolicy.enabled -}}
{{- $required = append $required $from -}}
{{- end -}}
{{- $given := list -}}
{{- range $required -}}
{{- if index . 1 -}}
{{- $given = append $given . -}}
{{- else if $a.enabled -}}
{{- fail (printf "%s is required when assistant.enabled is true: %s" (index . 0) (index . 2)) -}}
{{- end -}}
{{- end -}}
{{- if $a.enabled -}}
{{- $env := .Values.env -}}
{{- $operator := toString (get $env "ASSISTANT_MODEL_OPERATOR") -}}
{{- if and (eq (toString $env.ASSISTANT_PERSONAL_NOTES) "true") (not (trim $operator)) -}}
{{- fail "env.ASSISTANT_MODEL_OPERATOR is required when env.ASSISTANT_PERSONAL_NOTES is true: one line that names who runs the model" -}}
{{- end -}}
{{- if and $operator (not (and (trim $operator) (regexMatch "^\\P{Cc}{1,200}$" $operator))) -}}
{{- fail "env.ASSISTANT_MODEL_OPERATOR must be one line of 1 to 200 characters. In YAML, put it in quotes, or fold it with >- and not >" -}}
{{- end -}}
{{- with toString (get $env "ASSISTANT_MODEL_BASE_URL") -}}
{{- $url := trim . -}}
{{- /* The value is never printed: it may hold a password. */ -}}
{{- if not (regexMatch "^(?i:https)://[^/?#@\\s]+(/[^?#\\s]*)?$" $url) -}}
{{- fail "env.ASSISTANT_MODEL_BASE_URL must be an https address with no user name, query, fragment or space: the address of the model's provider or gateway" -}}
{{- end -}}
{{- if regexMatch "^[^/]+//[^/]+/(.*/)?v1(/messages(/count_tokens)?)?/*$" $url -}}
{{- fail "env.ASSISTANT_MODEL_BASE_URL must stop before /v1: the server adds /v1/messages" -}}
{{- end -}}
{{- end -}}
{{- else if ne (len $given) (len $required) -}}
{{- $set := concat $given (list $from
  (list "assistant.meter.url" $a.meter.url)
  (list "assistant.modelCa.configMapName" $a.modelCa.configMapName)) -}}
{{- range $name, $_ := .Values.env -}}
{{- if hasPrefix "ASSISTANT_" $name -}}
{{- $set = append $set (list (printf "env.%s" $name) true) -}}
{{- end -}}
{{- end -}}
{{- $names := list -}}
{{- range $set -}}
{{- if index . 1 -}}
{{- $names = append $names (index . 0) -}}
{{- end -}}
{{- end -}}
{{- if $names -}}
{{- fail (printf "assistant.enabled is false and these are set: %s. Set assistant.enabled to true, or remove them" (join ", " (uniq $names))) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "aios.securityContext" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
readOnlyRootFilesystem: true
allowPrivilegeEscalation: false
capabilities:
  drop: [ALL]
seccompProfile:
  type: RuntimeDefault
{{- end -}}
