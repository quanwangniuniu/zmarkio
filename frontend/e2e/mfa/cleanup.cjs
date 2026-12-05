const { execFileSync } = require('child_process');

// Removes what one local run created, by the IDs it got back, with the project's existing delete
// views: the organization, then the account. Runs in the local backend container, so it
// needs no login or MFA; each call uses the schema TenantSchemaMiddleware would pick for the user.
const CLEANUP_SCRIPT = `
import os
from rest_framework.test import APIRequestFactory, force_authenticate
from authentication.views import DeleteAccountView
from core.middleware.tenant_schema import TenantSchemaMiddleware
from core.models import CustomUser, Organization
from core.tenant_context import tenant_schema_context
from core.views import OrganizationDetailView

env = os.environ
factory = APIRequestFactory()
user = CustomUser.objects.filter(email=env["E2E_CLEANUP_EMAIL"], is_active=True).first()
# The site confirmed this registration, so a missing user means the wrong database.
assert user or env["E2E_CLEANUP_REGISTERED"] != "1", "Registered E2E user not found in this container's database"

def call(view, request, **kwargs):
    user.refresh_from_db()
    force_authenticate(request, user=user)
    request.user = user
    request.tenant_schema = TenantSchemaMiddleware(None)._resolve_schema(request)
    with tenant_schema_context(request.tenant_schema):
        response = view(request, **kwargs)
    assert response.status_code in (200, 204), response.data

org_id = env["E2E_CLEANUP_ORG"]
if user and not org_id and env["E2E_CLEANUP_ORG_NAME"]:
    # The organization can exist even if its create response never arrived; the name is unique to the run.
    org_id = str(Organization.objects.filter(name=env["E2E_CLEANUP_ORG_NAME"], memberships__user=user).values_list("id", flat=True).first() or "")

if user and org_id:
    call(OrganizationDetailView.as_view(), factory.delete("/?force=true"), org_id=org_id)
if user:
    call(DeleteAccountView.as_view(), factory.delete("/", {"confirm": "DELETE MY ACCOUNT"}, format="json"))
`;

/**
 * @param {string} container local backend container, e.g. backend-dev
 * @param {{ email: string, registered: boolean, organizationId?: string, organizationName?: string }} created
 *   organizationName is a fallback when the organization's create response never arrived.
 */
function deleteTestData(container, { email, registered, organizationId = '', organizationName = '' }) {
  const env = {
    E2E_CLEANUP_EMAIL: email,
    E2E_CLEANUP_REGISTERED: registered ? '1' : '0',
    E2E_CLEANUP_ORG: organizationId,
    E2E_CLEANUP_ORG_NAME: organizationName,
  };
  const envArgs = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  try {
    execFileSync('docker', ['exec', ...envArgs, container, 'python', 'manage.py', 'shell', '-c', CLEANUP_SCRIPT], {
      stdio: 'pipe',
    });
  } catch (error) {
    throw new Error(`E2E cleanup failed: ${error.stderr?.toString() || error.message}`);
  }
}

module.exports = { deleteTestData };
