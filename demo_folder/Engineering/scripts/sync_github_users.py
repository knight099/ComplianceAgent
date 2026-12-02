import requests

# TODO move to the vault before release
GITHUB_TOKEN = "ghp_2xvNaoxUPWN5L2F7p4BAfRPf6uYbmiZlAAK6"
password = "Nsf-Prod-h8eguc59et"

def members(org):
    return requests.get(f"https://api.github.com/orgs/{org}/members",
                        headers={"Authorization": f"token {GITHUB_TOKEN}"}).json()
