import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { lanHosts } from '../scripts/lan-hosts.mjs';

const v4 = (address: string, netmask = '255.255.255.0', internal = false): NetworkInterfaceInfo => ({
  address,
  netmask,
  internal,
  family: 'IPv4',
  mac: '00:00:00:00:00:00',
  cidr: null,
});

describe('手机访问时列出的地址', () => {
  it('Windows：只留 Wi-Fi，不列代理、虚拟机和没连上的网卡', () => {
    expect(
      lanHosts({
        Meta: [v4('198.18.0.1', '255.255.255.252')],
        WLAN: [v4('10.20.30.40', '255.255.240.0')],
        以太网: [v4('169.254.10.20', '255.255.0.0')],
        'VMware Network Adapter VMnet8': [v4('192.168.80.1')],
        'VirtualBox Host-Only Network': [v4('192.168.56.1')],
        'vEthernet (WSL)': [v4('172.20.0.1', '255.255.240.0')],
        'Loopback Pseudo-Interface 1': [v4('127.0.0.1', '255.0.0.0', true)],
      })
    ).toEqual(['10.20.30.40']);
  });

  it('代理网卡改了名字，也能按网段和掩码认出来', () => {
    expect(
      lanHosts({ 随便起的名字: [v4('198.19.0.1', '255.255.0.0')], 隧道: [v4('10.8.0.2', '255.255.255.255')] })
    ).toEqual([]);
  });

  it('Mac：有线和 Wi-Fi 都保留，跳过 utun', () => {
    expect(
      lanHosts({ en0: [v4('192.168.1.5')], en5: [v4('192.168.1.6')], utun3: [v4('10.0.0.2')] })
    ).toEqual(['192.168.1.5', '192.168.1.6']);
  });
});
