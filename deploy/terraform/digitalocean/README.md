# DigitalOcean Terraform Module

Provisions an Ubuntu 24.04 Droplet with a zero-inbound firewall and runs the non-interactive Agent App Hub installer via cloud-init.

```bash
cd deploy/terraform/digitalocean
terraform init
terraform apply \
  -var="do_token=$DO_TOKEN" \
  -var="tailscale_auth_key=$TAILSCALE_AUTH_KEY" \
  -var="routing_mode=path" \
  -var="enable_herdr=true" \
  -var="db_backend=turso" \
  -var="enable_share=true"
```
