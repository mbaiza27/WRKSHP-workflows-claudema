import { getAnthropic } from "./anthropic";

// Creates a new Managed Agent session on Anthropic's platform.
// Accepts an array of vault IDs so the agent can authenticate
// with external MCP servers (GitHub, Notion, Slack, etc.)
// using per-user credentials stored in each vault.
export async function createSession(vaultIds: string[]) {
  const client = getAnthropic();

  // These identify which agent config and cloud environment
  // to use, set in the Anthropic console.
  const agentId = process.env.ANTHROPIC_AGENT_ID!;
  const environmentId = process.env.ANTHROPIC_ENVIRONMENT_ID!;

  // Create the session — this provisions a container on Anthropic's
  // infrastructure where the agent will run. The vault_ids give the
  // agent access to user-specific MCP credentials.
  const session = await client.beta.sessions.create({
    agent: agentId,
    environment_id: environmentId,
    vault_ids: vaultIds,
  });

  // Return the IDs needed by the workflow and database
  return {
    anthropicSessionId: session.id,
    agentId: session.agent.id,
    environmentId: session.environment_id,
  };
}
