export function GET() {
  const attr = (name, type, extra = {}) => ({ name, type, multiValued: false, required: false, mutability: "readWrite", returned: "default", uniqueness: "none", ...extra });
  return Response.json({ schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], totalResults: 1, Resources: [{
    id: "urn:ietf:params:scim:schemas:core:2.0:User", name: "User",
    attributes: [attr("userName", "string", { required: true, uniqueness: "server" }), attr("displayName", "string"), attr("externalId", "string"),
      attr("active", "boolean"), attr("roles", "complex", { multiValued: true, description: "reviewer, analyst or admin; add approver to allow approvals" })],
  }] }, { headers: { "Content-Type": "application/scim+json" } });
}
