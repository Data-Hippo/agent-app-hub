terraform {
  required_version = ">= 1.5"
  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.40"
    }
  }
}

provider "digitalocean" {
  token = var.do_token
}

resource "digitalocean_droplet" "aah" {
  name   = var.name
  image  = "ubuntu-24-04-x64"
  region = var.region
  size   = var.size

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

resource "digitalocean_firewall" "aah_zero_inbound" {
  name        = "${var.name}-zero-inbound"
  droplet_ids = [digitalocean_droplet.aah.id]

  outbound_rule {
    protocol              = "tcp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }
  outbound_rule {
    protocol              = "udp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }
}
