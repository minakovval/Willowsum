output "server_public_ip" {
  description = "The reserved public address of the server (A record of willowsum.mina.yachts). Read it locally with `tofu output`; never commit it."
  value       = oci_core_public_ip.server.ip_address
}
