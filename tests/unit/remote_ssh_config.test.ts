import { describe, expect, it } from 'vitest';
import { sshConfigHosts } from '../../electron/remote/sshConfig';

const FIXTURE = `# Fixture config, not a real file
Include ~/.ssh/config.d/*

Host bigbox build-server
  HostName 192.0.2.10
  User alice
  IdentityFile ~/.ssh/id_ed25519

host *.example.org
  ProxyJump bastion

Host=bastion
Host "quoted-name" !blocked other?? # trailing comment
HOST   lab-01   bigbox
Match host foo
  User bob
Host -oProxyCommand=evil bad$name
\tHost indented
`;

describe('sshConfigHosts', () => {
  it('returns concrete aliases in order and skips patterns, negations, Match and Include', () => {
    expect(sshConfigHosts(FIXTURE)).toEqual(['bigbox', 'build-server', 'bastion', 'quoted-name', 'lab-01', 'indented']);
  });

  it('handles empty text and CRLF line ends', () => {
    expect(sshConfigHosts('')).toEqual([]);
    expect(sshConfigHosts('Host a\r\nHost b\r\n')).toEqual(['a', 'b']);
  });
});
