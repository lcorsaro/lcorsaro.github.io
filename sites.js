// The team's site list. Edit this file to change it for everyone.
// lat, lon: decimal degrees. elev: metres. drive: minutes from Fairbanks in winter.
// dark: 0 to 1, how good the site is once it is clear (city light, blocked horizon).
// Pins and drive times are approximate: check them before relying on them.
const SITES = [
  {id:'poker',   name:'Poker Flat',        lat:65.126, lon:-147.479, elev:210, drive:50, dark:1.00, note:'Research range. We have access.', q:'Poker Flat Research Range, Alaska'},
  {id:'cleary',  name:'Cleary Summit',     lat:65.050, lon:-147.430, elev:680, drive:35, dark:0.98, note:'Pull-outs at the pass. All-wheel drive advised in winter.', q:'Cleary Summit, Steese Highway, Alaska'},
  {id:'murphy',  name:'Murphy Dome',       lat:64.952, lon:-148.357, elev:877, drive:45, dark:1.00, note:'Highest point near town, open all round, windy. Steep road.', q:'Murphy Dome, Alaska'},
  {id:'ester',   name:'Ester Dome',        lat:64.880, lon:-148.070, elev:720, drive:30, dark:0.90, note:'Close to town and often above the ice fog. Steep road.', q:'Ester Dome, Fairbanks, Alaska'},
  {id:'wicker',  name:'Wickersham Dome',   lat:65.211, lon:-148.058, elev:690, drive:55, dark:1.00, note:'Trailhead parking on the Elliott Highway. No phone signal in places.', q:'Wickersham Dome Trailhead, Alaska'},
  {id:'chenalk', name:'Chena Lakes',       lat:64.757, lon:-147.215, elev:145, drive:30, dark:0.88, note:'Easy road, flat open view over the lake.', q:'Chena Lake Recreation Area, Alaska'},
  {id:'chenahs', name:'Chena Hot Springs', lat:65.053, lon:-146.056, elev:365, drive:80, dark:0.95, note:'End of Chena Hot Springs Road, hills on the horizon.', q:'Chena Hot Springs Resort, Alaska'},
  {id:'uaf',     name:'UAF campus',        lat:64.859, lon:-147.850, elev:180, drive:10, dark:0.72, note:'No drive, but city light and ice fog.', q:'Geophysical Institute, University of Alaska Fairbanks'},
  {id:'harding', name:'Harding Lake',      lat:64.437, lon:-146.855, elev:220, drive:55, dark:0.95, note:'A way out to the south-east when the hills are clouded in.', q:'Harding Lake State Recreation Area, Alaska'},
  {id:'nenana',  name:'Nenana',            lat:64.564, lon:-149.093, elev:110, drive:65, dark:0.90, note:'A way out to the south-west.', q:'Nenana, Alaska'},
  {id:'delta',   name:'Delta Junction',    lat:64.038, lon:-145.732, elev:360, drive:110,dark:0.92, note:'Long drive. For nights when Fairbanks is fully overcast.', q:'Delta Junction, Alaska'},
];
if (typeof module !== 'undefined') module.exports = {SITES};
