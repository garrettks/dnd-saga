// AppSync event publisher
// Locally this is a no-op. In production, publish to AppSync Events API.
// Replace the publish function body with an AWS SDK call when deploying.

export async function publish(
  campaignId: string,
  eventType: string,
  payload: Record<string, unknown>
): Promise<void> {
  if (process.env.NODE_ENV === 'development') {
    console.log(`[AppSync event] ${eventType}`, JSON.stringify(payload));
    return;
  }

  // TODO: Implement AppSync Events API call
  // const endpoint = process.env.APPSYNC_ENDPOINT;
  // const apiKey = process.env.APPSYNC_API_KEY;
  // await fetch(`${endpoint}/event`, { method: 'POST', ... });
  console.log(`[AppSync] campaign=${campaignId} event=${eventType}`, payload);
}
