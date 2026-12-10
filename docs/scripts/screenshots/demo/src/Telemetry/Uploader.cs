using System.Net;
using System.Net.Http.Json;

namespace Telemetry;

public sealed class Uploader(HttpClient client, Uri endpoint)
{
    private readonly HttpClient _client = client;
    private readonly Uri _endpoint = endpoint;
    private HttpStatusCode _lastStatus;

    public async Task UploadAsync(IReadOnlyList<object> batch)
    {
        var msg = new HttpRequestMessage(HttpMethod.Post, _endpoint)
        { Content = JsonContent.Create(batch) };
        var res = await _client.SendAsync(msg);
        _lastStatus = res.StatusCode;
    }
}
