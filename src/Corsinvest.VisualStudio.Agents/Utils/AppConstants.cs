/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

namespace Corsinvest.VisualStudio.Agents;

internal static class AppConstants
{
    public const string AppName = "cv4vs Agents";
    public const string AppId = "cv4vs-agents";
    public const string AppDescription = "Claude Code AI assistant for Visual Studio by Corsinvest";

    /// <summary>The Marketplace's <c>publisher.extension</c> name: <c>publisher</c> and
    /// <c>identity.internalName</c> in vs-publish.json, which the release uploads with. Change
    /// one, change the other, or the update check finds nothing and stays silent.</summary>
    public const string MarketplaceItemName = "Corsinvest.cv4vs-agents";

    public const string MarketplaceUrl = "https://marketplace.visualstudio.com/items?itemName=" + MarketplaceItemName;
}
