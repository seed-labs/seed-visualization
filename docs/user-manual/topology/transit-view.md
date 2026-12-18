[User manual](../user-manual.md) / [Topology](README.md)

# Explore the transit view

Choose **TRANSIT MAP** on Home to open **/pro/transitMap**. This view starts at the transit level and omits deeper host detail initially. It is useful when comparing the networks connecting exchanges.

![Transit-level network view](../../../InternetMap-Toplogy/docs/assets/transitMap.png)

## Choose the initial scope

If prompted to display all nodes, choose **Yes** for the full initial view or **No** to select groups through **Settings ? Categories**.

## Limit the number of transit networks

1. Open **Settings** and change **Num of Transit**.
2. Click outside the number field.
3. Wait for the diagram to redraw.

The count and ASN selector stay synchronized. Changing the count selects the highest-weight ASes; confirming an ASN selection updates the count. Weight is the number of `Router` and `BorderRouter` nodes in the AS, excluding nodes whose first network is `net0`. Higher counts rank first; ties are ordered by ASN. Hover over the question mark next to the count for a reminder. Use the selector when you need specific ASNs.

![Transit count control and resulting diagram](../../../InternetMap-Toplogy/docs/assets/transit_by_number.png)

## Choose by ASN

1. Click the **Transits...** / **Transit** selection button in Settings.
2. Select the ASNs you want to inspect.
3. Enable **Display details** if you want details while hovering over an ASN.
4. Click **Confirm** and wait for the diagram to update.
5. Reopen the selector to change or broaden the selection.

![Transit ASN selection dialog](../../../InternetMap-Toplogy/docs/assets/transit_by_name2.png)

Filtering the diagram does not disable unselected transit networks. To inspect deeper nodes, expand them or switch to [MAP](network-map.md). Use [Search](search-display.md) when you know an endpoint's name or address.

Settings includes a **Topology Explorer** switch. Explorer lists all loaded IXs and Transit ASs; blue items are visible and clickable in the current map, while black items are not currently shown. Click an AS to highlight its routers and directly connected network nodes. Both Explorer and Settings can stay open while you interact with the map; closing Explorer clears the highlight and turns its switch off.

[Back to Topology](README.md)
