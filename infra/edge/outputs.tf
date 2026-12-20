# The application's audience tag: the app checks it in the Access token (C9b). An address, not a secret; null while off.
output "app_aud" {
  value = one(cloudflare_zero_trust_access_application.app[*].aud)
}
