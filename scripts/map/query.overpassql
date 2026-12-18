[out:json][timeout:60];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|primary_link|secondary_link)$"](23.215,77.385,23.258,77.445);
  way["natural"="water"](23.205,77.370,23.268,77.455);
  relation["natural"="water"](23.205,77.370,23.268,77.455);
  way["leisure"="park"](23.215,77.385,23.258,77.445);
  way["landuse"~"^(grass|forest|recreation_ground)$"](23.215,77.385,23.258,77.445);
  way["railway"="rail"](23.215,77.385,23.258,77.445);
);
out geom;
