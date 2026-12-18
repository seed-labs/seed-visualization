## transitMap

Similar to the map page in function, the difference lies in the display dimension. transitMap only shows up to the transit dimension and does not display the Host at a deeper level. 
- display
  - [by number](#by-number)
  - [by name](#by-name)
  - [full / partial](#full--partial)

![transitMap.png](assets/transitMap.png)

### by number
By default, all transit is displayed. `Num of Transit` and the AS checkboxes are synchronized: changing the number selects the highest weighted ASs, and confirming a checkbox selection updates the number to match.

Transit AS weight counts nodes whose role is `Router` or `BorderRouter`, excluding nodes whose first network is `net0`. ASs with more such router nodes rank first; ties are ordered by ASN. Hover over the question mark beside the number control for this explanation.

![transit_by_number.png](assets/transit_by_number.png)

### by name
Display according to the ASN name of the selected transit. By default, all are displayed.

1. Click `Transit`
2. Select ASN. Hover the mouse over the corresponding ASN to Display its detailed information. `Display details` can turn this function off/on
3. Click `Confirm` to take effect and wait for re-rendering

The Settings panel also provides a `Topology Explorer` switch. When enabled, a draggable panel lists all IXs and Transit ASs in the loaded topology. Items currently visible in the map are blue and clickable; other items remain black. Close the panel or turn off the switch to hide it and clear highlighting. Click an AS to thicken the borders of its router nodes and their directly connected network nodes.

The Settings and Topology Explorer panels are both draggable and non-modal, so either can remain open while you use the other panel or interact with the map.

![transit_by_name1.png](assets/transit_by_name1.png)
![transit_by_name2.png](assets/transit_by_name2.png)
![transit_by_name3.png](assets/transit_by_name3.png)
![transit_by_name4.png](assets/transit_by_name4.png)

### full / partial
As soon as you enter the webpage, a prompt will appear asking whether you want to display all the nodes.

- Yes
  - Display all nodes
- No
  - Please select the options to be displayed in the "Settings -> Categories" section.

![transitMap1.png](assets/transitMap1.png)
