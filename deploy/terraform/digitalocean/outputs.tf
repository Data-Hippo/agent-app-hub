output "droplet_id" {
  value = digitalocean_droplet.aah.id
}

output "public_ipv4" {
  description = "Egress IPv4 (all inbound ports are blocked by firewall; connect over Tailscale)"
  value       = digitalocean_droplet.aah.ipv4_address
}
