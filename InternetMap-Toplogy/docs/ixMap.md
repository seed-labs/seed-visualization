## ixMap

Similar to the map page in function, the difference lies in the display dimension. ixMap only shows up to the IX dimension and does not display the Host at a deeper level.
IX refers to the "star" in the map.
- display
  - [by number](#by-number)
  - [by name](#by-name)
  - [full / partial](#full--partial)

![ixMap.png](assets/ixMap.png)

### by number
The `Num of IX` and `IX` controls are synchronized. Changing the number selects that many IXs from the available list; changing the IX selection updates the number. IXs have no weight ranking, so their list order does not represent priority. The number change takes effect immediately, while a manual selection takes effect when focus leaves the selector.

![ix_by_number.png](assets/ix_by_number.png)

### by name
Display according to the ix name of the selected ix. By default, all are displayed.

1. Select IX. 
2. After making your selection, simply click anywhere outside the IX selection box to take effect.

The Settings panel also provides a `Topology Explorer` switch. When enabled, a draggable panel lists all IXs and Transit ASs in the loaded topology. Items currently visible in the map are blue and clickable; other items remain black. Close the panel or turn off the switch to hide it and clear highlighting. Click an IX to thicken its border. The Settings and Explorer panels can both stay open while you use either one or interact with the map.

![ix_by_name1.png](assets/ix_by_name1.png)
![ix_by_name2.png](assets/ix_by_name2.png)

### full / partial
As soon as you enter the webpage, a prompt will appear asking whether you want to display all the nodes.

- Yes
  - Display all nodes
- No
  - Please select the options to be displayed in the "Settings -> Categories" section.

![ixMap1.png](assets/ixMap1.png)
