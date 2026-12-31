output "server_public_ip" {
  description = "The reserved public address of the server (A record of app.mirasum.com). Read it locally with `tofu output`; never commit it."
  value       = oci_core_public_ip.server.ip_address
}
