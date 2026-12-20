[out:json][timeout:60];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|primary_link|secondary_link)$"](28.655,77.165,28.705,77.240);
  way["natural"="water"](28.645,77.150,28.715,77.255);
  relation["natural"="water"](28.645,77.150,28.715,77.255);
  way["leisure"="park"](28.655,77.165,28.705,77.240);
  way["landuse"~"^(grass|forest|recreation_ground)$"](28.655,77.165,28.705,77.240);
  way["railway"="rail"](28.655,77.165,28.705,77.240);
);
out geom;
