{{/*
"true" when the webhook is on and the image knows what goes with it: signed reservations, the
validating webhook and the flags for them. A plugin of 0.3.2 or older exits on a flag it does not
know, and with it the device plugin and both webhooks would be gone. A tag that is not a version
number, a branch build say, is taken to be newer.
*/}}
{{- define "open-vgpu.signs" -}}
{{- if and .Values.webhook.enabled (not (regexMatch "^v?0\\.([0-2]\\.[0-9]+|3\\.[0-2])([-+@].*)?$" (toString .Values.image.tag))) -}}
true
{{- end -}}
{{- end -}}
