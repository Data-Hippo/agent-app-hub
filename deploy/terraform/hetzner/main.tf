terraform {
  required_version = ">= 1.5"
  required_providers {
    hcloud = {
      source  = "hetznercloud/hcloud"
      version = "~> 1.48"
    }
  }
}

provider "hcloud" {
  token = var.hcloud_token
}

resource "hcloud_firewall" "aah_zero_inbound" {
  name = "${var.name}-zero-inbound"
  # No inbound rules: access is exclusively via Tailscale!
  rule {
    direction       = "out"
    protocol        = "tcp"
    port            = "any"
    destination_ips = ["0.0.0.0/0", "::/0"]
  }
  rule {
    direction       = "out"
    protocol        = "udp"
    port            = "any"
    destination_ips = ["0.0.0.0/0", "::/0"]
  }
}

resource "hcloud_server" "aah" {
  name         = var.name
  image        = "ubuntu-24.04"
  server_type  = var.server_type
  location     = var.location
  firewall_ids = [hcloud_firewall.aah_zero_inbound.id]

  user_data = <<-EOF
    #cloud-config
    runcmd:
      - |
        export AGENT_APP_HUB_NON_INTERACTIVE=1
        export AGENT_APP_HUB_ROUTING_MODE="${var.routing_mode}"
        export AGENT_APP_HUB_DOMAIN="${var.domain}"
        export AGENT_APP_HUB_BRAND_NAME="${var.brand_name}"
        export AGENT_APP_HUB_ALLOWED_USERS="${var.allowed_users}"
        export TAILSCALE_AUTH_KEY="${var.tailscale_auth_key}"
        export CF_API_TOKEN="${var.cloudflare_api_token}"
        export AGENT_APP_HUB_FUNNEL_KEY="${var.funnel_auth_key}"
        export AGENT_APP_HUB_DB_BACKEND="${var.db_backend}"
        export AGENT_APP_HUB_FEATURE_HERDR="${var.enable_herdr}"
        export AGENT_APP_HUB_FEATURE_AGENTS="${var.enable_coding_agents}"
        export AGENT_APP_HUB_FEATURE_SHARE="${var.enable_share}"
        export AGENT_APP_HUB_FEATURE_BACKUPS="${var.enable_backups}"
        export AGENT_APP_HUB_FEATURE_AGENT_API="${var.enable_agent_api}"
        export AGENT_APP_HUB_FEATURE_ZRAM="${var.enable_zram}"
        curl -fsSL https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/install.sh | bash -s -- --yes
  EOF
}
