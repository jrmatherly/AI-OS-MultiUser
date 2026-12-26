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
- name: {{ $name }}
  value: {{ $value | toString | quote }}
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

{{/* The assistant's required values when it is on, and no value of its own when it is off. */}}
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
{{- if $a.enabled -}}
{{- if .Values.networkPolicy.enabled -}}
{{- $required = append $required $from -}}
{{- end -}}
{{- range $required -}}
{{- if not (index . 1) -}}
{{- fail (printf "%s is required when assistant.enabled is true: %s" (index . 0) (index . 2)) -}}
{{- end -}}
{{- end -}}
{{- else -}}
{{- $set := concat $required (list $from
  (list "assistant.meter.url" $a.meter.url)
  (list "assistant.modelCa.configMapName" $a.modelCa.configMapName)) -}}
{{- range $name, $_ := .Values.env -}}
{{- if hasPrefix "ASSISTANT_" $name -}}
{{- $set = append $set (list (printf "env.%s" $name) true) -}}
{{- end -}}
{{- end -}}
{{- range $set -}}
{{- if index . 1 -}}
{{- fail (printf "%s is set and assistant.enabled is false: set assistant.enabled to true, or remove the value" (index . 0)) -}}
{{- end -}}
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
