# Hetzner Cloud Terraform Module (~€4/mo)

Provisions an Ubuntu 24.04 `cx22` (2 vCPU / 4 GB RAM) server with a zero-inbound firewall and runs the non-interactive Agent App Hub installer via cloud-init.

```bash
cd deploy/terraform/hetzner
terraform init
terraform apply \
  -var="hcloud_token=$HCLOUD_TOKEN" \
  -var="tailscale_auth_key=$TAILSCALE_AUTH_KEY" \
  -var="routing_mode=subdomain" \
  -var="domain=apps.example.com" \
  -var="cloudflare_api_token=$CF_API_TOKEN" \
  -var="enable_herdr=true" \
  -var="db_backend=turso" \
  -var="enable_share=true"
```
