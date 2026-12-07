const { request, getJson, previous, save, run } = require('./shared.cjs');

const products = {
  debian:['Debian','debian','https://www.debian.org/releases/','https://www.debian.org/distrib/'],
  ubuntu:['Ubuntu','ubuntu','https://ubuntu.com/about/release-cycle','https://ubuntu.com/download'],
  rhel:['Red Hat Enterprise Linux','redhat','https://access.redhat.com/support/policy/updates/errata','https://developers.redhat.com/products/rhel/download'],
  centos:['CentOS Linux','centos','https://www.centos.org/centos-linux/','https://vault.centos.org/'],
  'centos-stream':['CentOS Stream','centos','https://www.centos.org/centos-stream/','https://www.centos.org/download/'],
  'rocky-linux':['Rocky Linux','rockylinux','https://docs.rockylinux.org/releases/','https://rockylinux.org/download'],
  fedora:['Fedora','fedora','https://docs.fedoraproject.org/en-US/releases/lifecycle/','https://fedoraproject.org/'],
  opensuse:['openSUSE Leap','opensuse','https://en.opensuse.org/Lifetime','https://get.opensuse.org/leap/'],
  linuxmint:['Linux Mint','linuxmint','https://linuxmint.com/download_all.php','https://linuxmint.com/download_all.php'],
  arch:['Arch Linux','archlinux','https://archlinux.org/releng/releases/','https://archlinux.org/download/',archReleases],
  kali:['Kali Linux','kalilinux','https://www.kali.org/releases/','https://www.kali.org/get-kali/',kaliReleases],
  windows:['Windows','windows11','https://learn.microsoft.com/en-us/windows/release-health/','https://www.microsoft.com/software-download/'],
  'windows-server':['Windows Server','windows11','https://learn.microsoft.com/en-us/windows-server/get-started/windows-server-release-info','https://www.microsoft.com/en-us/evalcenter/'],
  macos:['macOS','apple','https://support.apple.com/en-us/100100','https://support.apple.com/en-us/102662'],
  mysql:['MySQL'], nginx:['Nginx'], python:['Python'], nodejs:['Node.js'],
  redis:['Redis','redis'],
  mongodb:['MongoDB','mongodb'],
  postgresql:['PostgreSQL','postgres'],
  mariadb:['MariaDB'],
  elasticsearch:['Elasticsearch','elasticsearch'],
  rabbitmq:['RabbitMQ'],
  valkey:['Valkey']
};
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;

async function archReleases() {
  const { releases } = await getJson('https://archlinux.org/releng/releases/json/');
  return releases.filter(row => date(row.release_date) && /^\d{4}\.\d{2}\.\d{2}$/.test(row.version))
    .slice(0,12).map(row => ({ version:row.version, released:row.release_date,
      latest:'https://archlinux.org/releng/releases/' + row.version + '/' }));
}
async function kaliReleases() {
  const html = await (await request('https://www.kali.org/releases/')).text();
  const entries = [...html.matchAll(/Kali (\d{4}\.\d+)\s+[-–]\s+(\d{1,2})(?:st|nd|rd|th)\s+([A-Za-z]+),\s+(\d{4})/g)];
  return entries.slice(0,12).flatMap(([,version,day,month,year]) => {
    const parsed = new Date(day + ' ' + month + ' ' + year + ' UTC');
    return Number.isNaN(parsed.getTime()) ? [] : [{ version, released:parsed.toISOString().slice(0,10) }];
  });
}

async function main() {
  const prior = await previous('eol.json');
  const at = new Date().toISOString();
  const results = await Promise.allSettled(Object.entries(products).map(async ([id,[name,brand,official,download,loadRolling]]) => {
    const url = loadRolling ? official : 'https://endoflife.date/' + id;
    const family = id === 'macos' ? 'macOS' : id.startsWith('windows') ? 'Windows' : official ? 'Linux' : undefined;
    const meta = {id,name,url,source:url,checkedAt:at,family,brand,official,download,rolling:Boolean(loadRolling)};
    if (loadRolling) {
      const releases = await loadRolling();
      if (!releases.length) throw Error('No published images for ' + id);
      return {...meta,releases};
    }
    const { result } = await getJson('https://endoflife.date/api/v1/products/' + id + '/');
    if (!result?.releases?.length) throw Error('No release cycles for ' + id);
    return {...meta,official:official || result.links?.releasePolicy,source:result.links?.html || url,releases:result.releases.map(row => ({
      version:row.name, label:row.label, released:date(row.releaseDate),
      activeUntil:date(row.eoasFrom), eol:date(row.eolFrom), extendedUntil:date(row.eoesFrom),
      ...(id==='windows-server' && row.name==='2016' ? {
        securityUntil:'2030-01-07', policy:'https://learn.microsoft.com/lifecycle/products/windows-server-2016'
      } : {}),
      ended:row.isEol === true, lts:row.isLts === true,
      latest:row.latest?.link || null
    }))};
  }));
  if (!results.some(row => row.status === 'fulfilled')) throw Error('No lifecycle data verified');
  const ids=Object.keys(products);
  const items=results.flatMap((row,i) => {
    if(row.status === 'fulfilled') return [row.value];
    console.warn(ids[i]+': lifecycle feed unavailable');
    return prior.items?.filter(item => item.id === ids[i]) || [];
  });
  await save('eol.json',{ at,items });
}
if (require.main===module) run(main);
