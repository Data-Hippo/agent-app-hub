# 1-Click AWS CloudFormation Deployment

Launch Agent App Hub on an encrypted Ubuntu 24.04 EC2 instance with **zero inbound public ports** (Tailscale + AWS SSM only) and optional versioned S3 hot backups for your self-hosted Turso databases.

[![Launch Stack](https://s3.amazonaws.com/cloudformation-examples/cloudformation-launch-stack.png)](https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?templateURL=https://raw.githubusercontent.com/Data-Hippo/agent-app-hub/main/deploy/aws/cloudformation.yaml&stackName=agent-app-hub)

## Parameters you can toggle at launch

- **RoutingMode**: `subdomain` (`apps.yourdomain.com` + wildcard TLS via Cloudflare) or `path` (zero-domain `*.ts.net`)
- **DatabaseBackend**: `turso` *(default)*, `mysql` (MySQL 8.4 LTS), or `none` (lean)
- **Plugin Feature Flags**: `EnableHerdr`, `EnableCodingAgents`, `EnableShare`, `EnableBackups`, `EnableAgentApi`, `EnableZram`
- **Access**: `AllowedUsers` defaults to `*` (any untagged human on your tailnet)

## After launch (~2 minutes)

1. Check progress via AWS Systems Manager Session Manager (no SSH key or port 22 needed):
   ```bash
   aws ssm start-session --target <InstanceId>
   sudo tail -f /var/log/agent-app-hub-bootstrap.log
   sudo agent-app-hub doctor
   ```
2. In `subdomain` mode, add the one-line Split-DNS entry in **Tailscale Admin → DNS → Nameservers** pointing `<HubDomain>` to the host's Tailscale IP.
3. Open `https://<HubDomain>/` from any device on your tailnet!
