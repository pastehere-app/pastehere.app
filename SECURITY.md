# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub:
<https://github.com/pastehere-app/pastehere.app/security/advisories/new>

Include what you found, how to reproduce it, and what an attacker could do
with it. You will get a reply within a few days. Once a fix is released, the
advisory is published and you are credited unless you prefer otherwise.

## Supported versions

Fixes are released for the newest version only. If you run your own instance,
stay on the latest release; see [Updating](docs/self-hosting.md#updating).

## Scope

The design and its limits are described in [docs/crypto.md](docs/crypto.md).
Reports of particular interest:

- anything that lets the server, or someone with its database or file store,
  read content or obtain a room key;
- anything that lets someone who is not a member of a room read, add or delete
  its content;
- weaknesses in the pairing handshake or in how keys are stored on a device.

The limits listed in the threat model there are known and by design: a
compromised device, a server that serves modified JavaScript, metadata visible
to the server, and the absence of key rotation.

## Status

The code has not been independently audited.
