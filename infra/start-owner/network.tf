# Reserved public address of the manual server (release cloud C3, CICD-07 FR1, NFR-01 FR1).
#
# The server is NOT managed here (owner decision Q-064 «в»): there is no oci_core_instance, no VNIC attachment and no
# network resource, so no plan can replace or destroy it, and its metadata and user_data are not touched. The code only
# *looks up* the server's primary private IP (read-only data sources, by server_ocid) and attaches one reserved
# public IP to it. A reserved public IP is free while it is attached and survives the loss of the server.
#
# Security list (ports 22, 80, 443) stays manual and untouched: SSH 22 stays open, key only (owner, 2026-12-10).
#
# One-time hand step before the first apply (README «Reserved address»): a private IP holds one public IP, so the
# ephemeral one must be removed first in the console; the address then changes once.

data "oci_core_vnic_attachments" "server" {
  compartment_id = local.server_compartment_id
  instance_id    = var.server_ocid
}

locals {
  server_vnic_ids = [for a in data.oci_core_vnic_attachments.server.vnic_attachments : a.vnic_id if a.state == "ATTACHED"]
}

data "oci_core_private_ips" "server" {
  vnic_id = one(local.server_vnic_ids)
}

locals {
  primary_private_ip_ids = [for p in data.oci_core_private_ips.server.private_ips : p.id if p.is_primary]
}

resource "oci_core_public_ip" "server" {
  compartment_id = local.compartment_id
  lifetime       = "RESERVED"
  display_name   = "${local.name}-server"
  private_ip_id  = one(local.primary_private_ip_ids)
  freeform_tags  = local.tags

  # A change of the address would break the DNS record and the allow-lists; removing it is a deliberate code change.
  lifecycle {
    prevent_destroy = true

    precondition {
      condition     = length(local.server_vnic_ids) == 1 && length(local.primary_private_ip_ids) == 1
      error_message = "The server must have exactly one attached VNIC with one primary private IP; stop and tell the lead."
    }
  }
}
