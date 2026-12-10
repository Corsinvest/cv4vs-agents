using System.Net;
using Net;
using Xunit;

namespace Net.Tests;

public class RetryPolicyTests
{
    [Fact]
    public async Task Returns_the_first_success()
    {
        using var client = new HttpClient(new Answering(HttpStatusCode.OK));

        var res = await RetryPolicy.SendWithRetryAsync(client, new HttpRequestMessage(HttpMethod.Get, "http://x/"));

        Assert.Equal(HttpStatusCode.OK, res.StatusCode);
    }

    private sealed class Answering(HttpStatusCode status) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            => Task.FromResult(new HttpResponseMessage(status));
    }
}
