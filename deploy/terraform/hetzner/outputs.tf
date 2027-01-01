output "server_id" {
  value = hcloud_server.aah.id
}

output "public_ipv4" {
  description = "Egress IPv4 (all inbound ports are blocked by firewall; connect over Tailscale)"
  value       = hcloud_server.aah.ipv4_address
}
