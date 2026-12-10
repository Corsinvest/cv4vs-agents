/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
 
using Corsinvest.VisualStudio.Agents.Core;
using Xunit;

namespace Corsinvest.VisualStudio.Agents.Tests;

/// <summary>When the chat says a newer extension is on the Marketplace: the version read out of
/// the gallery's answer, and the comparison with the one running.</summary>
public class ExtensionUpdateTests
{
    // Trimmed from a real answer to the item-name query (2026-12-10): versions newest first.
    private const string GalleryAnswer = """
        {"results":[{"extensions":[{"publisher":{"publisherName":"Corsinvest"},
          "extensionName":"cv4vs-agents","displayName":"cv4vs Agents",
          "versions":[{"version":"1.16.1","flags":"validated","lastUpdated":"2026-11-24T11:35:58.57Z"},
                      {"version":"1.16.0","flags":"validated","lastUpdated":"2026-11-16T12:46:05.78Z"}]}],
          "resultMetadata":[]}]}
        """;

    [Fact]
    public void ParseLatest_TakesTheFirstVersion()
        => Assert.Equal("1.16.1", ExtensionUpdate.ParseLatest(GalleryAnswer));

    [Fact]
    public void ParseLatest_NoExtension_IsNull()
        => Assert.Null(ExtensionUpdate.ParseLatest("""{"results":[{"extensions":[]}]}"""));

    [Theory]
    [InlineData("1.17.0", "1.16.1", true)]
    [InlineData("1.16.1", "1.16.1", false)]
    [InlineData("1.16.1", "1.17.0", false)]
    [InlineData("2.0.0", "1.99.99", true)]
    // A preview is behind the release it is a candidate for, ahead of the one before it.
    [InlineData("1.17.0", "1.17.0-rc1", true)]
    [InlineData("1.16.1", "1.17.0-rc1", false)]
    // Build metadata takes no part in precedence.
    [InlineData("1.16.1", "1.16.1+abc123", false)]
    [InlineData("garbage", "1.16.1", false)]
    [InlineData("1.16.1", null, false)]
    public void SemVer_IsNewer(string latest, string local, bool expected)
        => Assert.Equal(expected, SemVer.IsNewer(latest, local));
}
