/** VPN、代理、虚拟机的网卡，那些地址手机打不开 */
const VIRTUAL_NAME = /^(utun|tun|tap|wg|ppp|docker|br-|veth|vmnet|vmware|vboxnet|virtualbox|bridge)/i;

function isLanAddress({ family, internal, address, netmask }) {
  if (family !== 'IPv4' || internal) return false;
  if (address.startsWith('169.254.')) return false; // 没连上网时系统自己分配的
  if (/^198\.1[89]\./.test(address)) return false; // 测速保留网段，Clash 等代理的虚拟网卡在用
  return !/^255\.255\.255\.25[245]$/.test(netmask); // 只容得下一两台设备，是点对点隧道
}

/** 同一 Wi-Fi 下的手机能打开的本机地址；参数是 os.networkInterfaces() 的结果 */
export function lanHosts(interfaces) {
  return Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL_NAME.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter(isLanAddress)
    .map((n) => n.address);
}
