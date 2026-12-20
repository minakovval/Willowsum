# Locally only. The API token is read from CLOUDFLARE_API_TOKEN (read -rs, never typed on the command line, never in a
# file): no credentials in the code. Token scope: Account → Access: Apps and Policies → Edit, this one account only.
provider "cloudflare" {}
