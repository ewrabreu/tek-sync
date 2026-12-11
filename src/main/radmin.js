const os = require('os');

/**
 * Detects the Radmin VPN IPv4 address (usually 26.x.x.x on the "Radmin VPN" adapter)
 * and also returns all non-internal IPv4 addresses as fallback.
 */
function getNetworkInfo() {
  const interfaces = os.networkInterfaces();
  let radminIp = null;
  const allIps = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;

      const isRadminAdapter = /radmin/i.test(name);
      const isRadminRange = addr.address.startsWith('26.');

      allIps.push({
        name,
        address: addr.address,
        isRadmin: isRadminAdapter || isRadminRange
      });

      if (!radminIp && (isRadminAdapter || isRadminRange)) {
        radminIp = addr.address;
      }
    }
  }

  // Prefer Radmin adapter name match over generic 26.x match if both exist
  const exactRadmin = allIps.find((i) => /radmin/i.test(i.name));
  if (exactRadmin) {
    radminIp = exactRadmin.address;
  }

  return {
    radminIp,
    preferredIp: radminIp || (allIps[0] ? allIps[0].address : '127.0.0.1'),
    allIps
  };
}

module.exports = { getNetworkInfo };
