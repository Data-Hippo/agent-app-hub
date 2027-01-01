variable "hcloud_token" {
  type      = string
  sensitive = true
}

variable "name" {
  type    = string
  default = "agent-app-hub"
}

variable "server_type" {
  type    = string
  default = "cx22" # 2 vCPU / 4 GB RAM (~€4/mo)
}

variable "location" {
  type    = string
  default = "ash" # Ashburn, VA (or nbg1, fsn1, hel1, hil)
}

variable "routing_mode" {
  type    = string
  default = "subdomain" # "subdomain" or "path"
}

variable "domain" {
  type    = string
  default = ""
}

variable "brand_name" {
  type    = string
  default = "Agent App Hub"
}

variable "allowed_users" {
  type    = string
  default = "*"
}

variable "tailscale_auth_key" {
  type      = string
  sensitive = true
}

variable "cloudflare_api_token" {
  type      = string
  sensitive = true
  default   = ""
}

variable "funnel_auth_key" {
  type      = string
  sensitive = true
  default   = ""
}

variable "enable_herdr" {
  type    = bool
  default = true
}

variable "enable_coding_agents" {
  type    = bool
  default = false
}

variable "db_backend" {
  type    = string
  default = "turso" # "turso" | "mysql" | "none"
}

variable "enable_share" {
  type    = bool
  default = true
}

variable "enable_backups" {
  type    = bool
  default = false
}

variable "enable_agent_api" {
  type    = bool
  default = true
}

variable "enable_zram" {
  type    = bool
  default = true
}
