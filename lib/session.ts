// Placeholder auth helper. The guide uses "Sign in with Vercel"
// via better-auth — this will be fleshed out in the auth step.
// For now, returns a hardcoded user ID for local development.
export async function requireUserId(): Promise<
  { userId: string } | { error: Response }
> {
  // TODO: Replace with real auth (Sign in with Vercel + better-auth)
  return { userId: "dev-user" };
}
