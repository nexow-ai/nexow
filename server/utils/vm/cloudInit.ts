// cloud-init user_data that makes a fresh Linux server show a graphical desktop on its
// framebuffer, so the provider's VNC console (Hetzner request_console / Vultr kvm) renders
// a usable PC rather than a text TTY. Installs a light XFCE desktop and auto-logs a user
// into X on tty1. Kept deliberately small; refine against a live console during verify.
//
// Not used for Windows (the provider ships a licensed desktop image already) and not used
// when resuming from a snapshot (the disk already has the desktop).

import type { VmCredentials, VmOs } from '~/widgets/vm/types'

const DEFAULT_USER = 'nexow'

/** The common XFCE + autologin-to-X setup, parameterised by the extra apt steps a distro
 *  needs. `extra` runs before the desktop install (e.g. add the Kali repo). */
function linuxDesktopCloudConfig(extra: string, desktopPkg: string, creds?: VmCredentials): string {
  const DESKTOP_USER = creds?.username || DEFAULT_USER
  // Top-level chpasswd runs in cloud-init's config stage, before the (slow) package install,
  // so the login works as soon as the prompt appears. JSON is valid YAML, so stringify quotes it safely.
  const setPassword = creds
    ? `chpasswd:\n  expire: false\n  users:\n    - { name: ${JSON.stringify(creds.username)}, password: ${JSON.stringify(creds.password)}, type: text }\n`
    : ''
  // A cloud-config (#cloud-config) document. runcmd installs the desktop and configures a
  // getty autologin on tty1 that starts X into XFCE for DESKTOP_USER.
  return `#cloud-config
users:
  - name: ${DESKTOP_USER}
    groups: [sudo]
    shell: /bin/bash
    sudo: ['ALL=(ALL) NOPASSWD:ALL']
    lock_passwd: false
${setPassword}package_update: true
packages:
  - xorg
  - ${desktopPkg}
  - dbus-x11
runcmd:
  - ${extra}
  - mkdir -p /etc/systemd/system/getty@tty1.service.d
  - printf '[Service]\\nExecStart=\\nExecStart=-/sbin/agetty --autologin ${DESKTOP_USER} --noclear %%I \\$TERM\\n' > /etc/systemd/system/getty@tty1.service.d/autologin.conf
  - printf 'if [ -z "$DISPLAY" ] && [ "$(tty)" = "/dev/tty1" ]; then startx; fi\\n' >> /home/${DESKTOP_USER}/.bash_profile
  - printf 'exec startxfce4\\n' > /home/${DESKTOP_USER}/.xinitrc
  - chown ${DESKTOP_USER}:${DESKTOP_USER} /home/${DESKTOP_USER}/.bash_profile /home/${DESKTOP_USER}/.xinitrc
  - systemctl daemon-reload
  - systemctl restart getty@tty1 || true
`
}

/** The user_data for a fresh (not snapshot-restored) Linux VM of this OS, or '' when the
 *  provider supplies a ready desktop image (Windows) or none is needed. */
export function cloudInitFor(os: VmOs, creds?: VmCredentials): string {
  switch (os) {
    case 'ubuntu':
      return linuxDesktopCloudConfig('true', 'xfce4', creds)
    case 'kali':
      // Install the Kali metapackage on top of the Debian base image via the Kali repo.
      return linuxDesktopCloudConfig(
        'apt-get install -y gnupg && wget -qO - https://archive.kali.org/archive-key.asc | apt-key add - && echo "deb http://http.kali.org/kali kali-rolling main contrib non-free non-free-firmware" > /etc/apt/sources.list.d/kali.list && apt-get update',
        'kali-desktop-xfce',
        creds
      )
    case 'windows':
      return ''
  }
}
