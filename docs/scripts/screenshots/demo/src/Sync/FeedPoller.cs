using System.Net;
using System.Net.Http.Headers;

namespace Sync;

public sealed class FeedPoller(HttpClient http, Uri feedUrl)
{
    private readonly HttpClient _http = http;
    private readonly Uri _feedUrl = feedUrl;
    private EntityTagHeaderValue _etag = EntityTagHeaderValue.Any;

    public async Task PollAsync(CancellationToken ct)
    {
        var req = new HttpRequestMessage(HttpMethod.Get, _feedUrl);
        req.Headers.IfNoneMatch.Add(_etag);
        using var res = await _http.SendAsync(req, ct);
        if (res.StatusCode == HttpStatusCode.NotModified) { return; }
        _etag = res.Headers.ETag ?? EntityTagHeaderValue.Any;
    }
}
