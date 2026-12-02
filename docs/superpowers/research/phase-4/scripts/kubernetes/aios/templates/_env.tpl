{{- define "aios.env" -}}
- {name: PUBLIC_URL, value: {{ .Values.publicUrl | quote }}}
- {name: DATABASE_URL_FILE, value: /run/secrets/aios/app_database_url}
- {name: AUTH_DATABASE_URL_FILE, value: /run/secrets/aios/auth_database_url}
- {name: BETTER_AUTH_SECRETS_FILE, value: /run/secrets/aios/auth_secrets}
- {name: PERSONAL_KEY_PEPPER_FILE, value: /run/secrets/aios/personal_key_pepper}
{{- end }}
{{- define "aios.sc" -}}
securityContext:
  runAsNonRoot: true
  runAsUser: 1000
  readOnlyRootFilesystem: true
  allowPrivilegeEscalation: false
  capabilities: {drop: [ALL]}
  seccompProfile: {type: RuntimeDefault}
{{- end }}
