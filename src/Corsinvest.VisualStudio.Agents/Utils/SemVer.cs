/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

namespace Corsinvest.VisualStudio.Agents;

/// <summary>The one question both update checks ask: is the published version ahead of the one
/// running here. Only the numeric release takes part, plus one pre-release rule.</summary>
internal static class SemVer
{
    /// <summary><c>true</c> when <paramref name="latest"/> is a newer release than
    /// <paramref name="local"/>; <c>false</c> when either does not parse.
    /// <para>Build metadata (<c>+SHA</c>) is ignored, as SemVer excludes it from precedence. A
    /// pre-release is compared by its numbers, except that a release with the same numbers is
    /// ahead of it: <c>1.17.0</c> is the update for someone running <c>1.17.0-rc1</c>. Two
    /// pre-releases are never ordered against each other: neither feed publishes them.</para></summary>
    public static bool IsNewer(string latest, string local)
    {
        var a = Parse(latest);
        var b = Parse(local);
        if (a is null || b is null) { return false; }
        for (var i = 0; i < 3; i++)
        {
            if (a[i] != b[i]) { return a[i] > b[i]; }
        }
        return IsPreRelease(local) && !IsPreRelease(latest);
    }

    private static int[] Parse(string version)
    {
        if (string.IsNullOrEmpty(version)) { return null; }
        // Drop build metadata and pre-release before splitting: "2.1.245+abc" / "2.1.245-beta.1".
        var core = version.Split('+')[0].Split('-')[0].Split('.');
        if (core.Length < 3) { return null; }
        var parts = new int[3];
        for (var i = 0; i < 3; i++)
        {
            if (!int.TryParse(core[i], out parts[i])) { return null; }
        }
        return parts;
    }

    private static bool IsPreRelease(string version) => version.Split('+')[0].Contains("-");
}
