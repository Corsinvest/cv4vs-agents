namespace Net;

public static class RetryPolicy
{
    public static async Task<HttpResponseMessage> SendWithRetryAsync(
        HttpClient client, HttpRequestMessage request, int maxAttempts = 3)
    {
        for (var attempt = 1; ; attempt++)
        {
            var response = await client.SendAsync(request);
            if (response.IsSuccessStatusCode || attempt == maxAttempts) { return response; }
            await Task.Delay(500);
        }
    }
}
