import { forwardProviderControl, rejectAcceptedControl, acceptControlResponse, rejectedControlResponse, isSuccess, beginGrokProviderAttempt } from "./provider-transport";
import { xaiFileNotFound, xaiFileIdFromPath, xaiFileIdHash, bindFileId, parseXaiFileMetadata } from "./file-ownership";
import { deleteXaiFileOwner, findXaiFileOwner } from "./media-store";
import { type ExecutionPlan } from "../plans/execution-plans";
import { forwardPlan } from "../proxy/plan-forward";
import { type AuthenticatedUser } from "../auth/types";
import { type AppDependencies, type RequestContext } from "../types";

export async function executeFileUploadPlan(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: AppDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  plan: ExecutionPlan,
  fallbackIdentityVersion: string | null
): Promise<Response> {
  const { attempt, target, credentials } = await beginGrokProviderAttempt(
    request, env, ctx, deps, requestContext, auth, plan, fallbackIdentityVersion
  );
  const { upstream, bytes } = await forwardProviderControl(
    request, deps, requestContext, target, credentials, attempt, request.body
  );
  const rejected = rejectedControlResponse(attempt, upstream, bytes);
  if (rejected) return rejected;
  const file = parseXaiFileMetadata(bytes);
  if (!file || !await bindFileId(
    env, file.fileId, auth.user.id, "upload", file.expiresAt, deps.now()
  )) {
    rejectAcceptedControl(attempt, upstream, "xai_file_binding_failed", "Provider file could not be bound to the caller");
  }
  return acceptControlResponse(attempt, upstream, bytes);
}

export async function executeFileOwnerPlan(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: AppDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  plan: ExecutionPlan,
  fallbackIdentityVersion: string | null
): Promise<Response> {
  const fileId = xaiFileIdFromPath(request, plan);
  const fileIdHash = await xaiFileIdHash(env, fileId);
  if (!await findXaiFileOwner(env, fileIdHash, auth.user.id)) {
    throw xaiFileNotFound();
  }
  const { attempt, target, credentials } = await beginGrokProviderAttempt(
    request, env, ctx, deps, requestContext, auth, plan, fallbackIdentityVersion
  );
  const response = await forwardPlan(
    request, ctx, deps, requestContext, plan, target, credentials, request.body, attempt
  );
  if (response.status === 404 || (request.method === "DELETE" && isSuccess(response.status))) {
    ctx.waitUntil(deleteXaiFileOwner(env, fileIdHash, auth.user.id).catch(() => {
      console.error(JSON.stringify({ event: "xai_file_owner_cleanup_failed", plan_id: plan.id }));
    }));
  }
  return response;
}
