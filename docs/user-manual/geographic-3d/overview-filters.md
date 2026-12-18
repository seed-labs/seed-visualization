[User manual](../user-manual.md) / [Geographic 3D](README.md)

# Overview and filters in 3D

Use **Overview** to understand the visible topology and focus on the groups relevant to your task. These controls are available on both live and uploaded topology pages.

![Overview panel with AS, IX, network, router, and host counts](../../../InternetMap-Geographic/docs/assets/current-dock-overview.png)

## Read the counts

The header reports rendered nodes and links, followed by counts for the currently displayed IX, router, network, and host nodes. These live counts respond to display filters and Node visibility settings. The separate statistic cards summarize the original loaded topology and remain unchanged by those visibility settings. The legend below explains how node types are drawn.

## Focus on an autonomous system

1. Click **Overview**, then the **AS** count card.
2. Open **Select AS** and search for or select one or more AS values.
3. If needed, enable the details option to inspect the listed routers.
4. Click **Apply AS filter**.
5. Inspect the related nodes and connections in the globe view.

## Focus on an exchange

1. Click the **IX** count card.
2. Select the exchanges you want to inspect.
3. Click **Apply IX filter**.
4. Use **Clear topology filters** to return to the unfiltered topology.

Selecting an AS or IX changes what the map displays; it does not stop other nodes or change routing. If a node remains hidden after clearing filters, check its visibility in [Settings](search-display.md).

In Settings, **Node visibility** controls node categories. Unchecking **Network** hides all network nodes and all topology links; recheck it to show them again. Network visibility is unavailable while Router is turned off.

Use topology filters to choose **which nodes** to show. Use a [capture filter](traffic-replay.md) to choose **which packets** to observe.

[Back to Geographic 3D](README.md)
