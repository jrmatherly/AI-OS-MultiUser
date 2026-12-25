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

{{/* The meter's three required values, checked only when it is on. */}}
{{- define "aios.meter.required" -}}
{{- $m := .Values.assistant.meter -}}
{{- if $m.enabled -}}
{{- $when := "is required when assistant.meter.enabled is true" -}}
{{- if not $m.from -}}
{{- fail (printf "assistant.meter.from %s: the NetworkPolicy peers that reach the meter, which are OpenShell's supervisor pods" $when) -}}
{{- end -}}
{{- if not .Values.secrets.assistant -}}
{{- fail (printf "secrets.assistant %s: the name of a Secret you created, with keys assistant_model_key and assistant_meter_key" $when) -}}
{{- end -}}
{{- if not $m.tlsSecretName -}}
{{- fail (printf "assistant.meter.tlsSecretName %s: the name of a kubernetes.io/tls Secret you created" $when) -}}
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
