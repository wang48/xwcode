import type { SVGProps } from 'react'
import brandMarkUrl from '/favicon.svg?inline'

export interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number
}

/** Shared inline-SVG wrapper: 24px grid, currentColor stroke. */
function Icon({ size = 18, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  )
}

export function IconFileText(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z" />
      <path d="M14 3.5V8h4.5" />
      <path d="M9 12h6" />
      <path d="M9 15.5h6" />
    </Icon>
  )
}

export function IconMore(props: IconProps) {
  return <Icon {...props} fill="currentColor" stroke="none">
    <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
  </Icon>
}

export function IconImage(props: IconProps) {
  return <Icon {...props}>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <circle cx="15.5" cy="8.5" r="1.5" />
    <path d="m4 17 5-6 7 9" />
  </Icon>
}

export function IconPencil(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 20h4L18.5 9.5a2.12 2.12 0 0 0-3-3L5 17z" />
      <path d="m13.5 6.5 3 3" />
    </Icon>
  )
}

export function IconCompose(props: IconProps) {
  return <Icon {...props}>
    <path d="M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6" />
    <path d="m17.2 3.8-8.7 8.7-.9 4 4-.9 8.7-8.7a2.2 2.2 0 0 0-3.1-3.1Z" />
  </Icon>
}

export function IconClipboard(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="6" y="5" width="12" height="15.5" rx="1.75" />
      <path d="M9.5 5V3.75h5V5" />
      <path d="M9 10h6" />
      <path d="M9 13.5h6" />
    </Icon>
  )
}

export function IconThumbUp(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 10.5v9" />
      <path d="M7 19.5H4.5A1.5 1.5 0 0 1 3 18v-6a1.5 1.5 0 0 1 1.5-1.5H7" />
      <path d="M7 10.5l4.2-7a1.6 1.6 0 0 1 2.6 1.8L12.2 9h5.6a2 2 0 0 1 2 2.4l-1.3 6.2a2 2 0 0 1-2 1.9H7" />
    </Icon>
  )
}

export function IconThumbDown(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 13.5v-9" />
      <path d="M7 4.5H4.5A1.5 1.5 0 0 0 3 6v6a1.5 1.5 0 0 0 1.5 1.5H7" />
      <path d="M7 13.5l4.2 7a1.6 1.6 0 0 0 2.6-1.8L12.2 15h5.6a2 2 0 0 0 2-2.4l-1.3-6.2a2 2 0 0 0-2-1.9H7" />
    </Icon>
  )
}

export function IconShare(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="18" cy="5.5" r="2.5" />
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="18.5" r="2.5" />
      <path d="M8.2 10.8l7.6-4" />
      <path d="M8.2 13.2l7.6 4" />
    </Icon>
  )
}

export function IconPaperPlane(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M21 3 10.5 13.5" />
      <path d="M21 3l-6.5 18-4-8-8-4z" />
    </Icon>
  )
}

export function IconHourglass(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 3h10" />
      <path d="M7 21h10" />
      <path d="M8 3c0 4.5 4 5 4 9s-4 4.5-4 9" />
      <path d="M16 3c0 4.5-4 5-4 9s4 4.5 4 9" />
    </Icon>
  )
}

export function IconChevronDown(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  )
}

export function IconChevronRight(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m9 6 6 6-6 6" />
    </Icon>
  )
}

export function IconChevronLeft(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m15 6-6 6 6 6" />
    </Icon>
  )
}

export function IconArrowDown(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5v14" />
      <path d="m5 12 7 7 7-7" />
    </Icon>
  )
}

export function IconSourceOrder(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 19V5m-3 3 3-3 3 3M12 6h9m-9 6h7m-7 6h5" />
    </Icon>
  )
}

export function IconGrip(props: IconProps) {
  return (
    <Icon {...props} fill="currentColor" stroke="none">
      <circle cx="9" cy="5" r="1.6" /><circle cx="15" cy="5" r="1.6" />
      <circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" />
      <circle cx="9" cy="19" r="1.6" /><circle cx="15" cy="19" r="1.6" />
    </Icon>
  )
}

export function IconArrowUpRight(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 17 17 7" />
      <path d="M8 7h9v9" />
    </Icon>
  )
}

export function IconMenu(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 7h16" />
      <path d="M4 12h16" />
      <path d="M4 17h16" />
    </Icon>
  )
}

export function IconPanelLeft(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9.5 4v16" />
    </Icon>
  )
}

export function IconPlus(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </Icon>
  )
}

export function IconSend(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 19V5" />
      <path d="m5 12 7-7 7 7" />
    </Icon>
  )
}

export function IconSteer(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 5v5a4 4 0 0 0 4 4h12m-5-5 5 5-5 5" />
    </Icon>
  )
}

export function IconQueuedMessage(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 4.5v11a3 3 0 0 0 3 3H20m-3-3 3 3-3 3M9 5.5h10M9 10.5h7" />
    </Icon>
  )
}

export function IconTrash(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 6.5h17m-14.5 0 1 13h10l1-13M9 6.5V4h6v2.5M10 10v6m4-6v6" />
    </Icon>
  )
}

export function IconStop(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none" />
    </Icon>
  )
}

export function IconSun(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2" />
      <path d="M12 19.5v2" />
      <path d="M2.5 12h2" />
      <path d="M19.5 12h2" />
      <path d="m5.2 5.2 1.4 1.4" />
      <path d="m17.4 17.4 1.4 1.4" />
      <path d="m18.8 5.2-1.4 1.4" />
      <path d="m6.6 17.4-1.4 1.4" />
    </Icon>
  )
}

export function IconMoon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5 8.6 8.6 0 1 0 20.5 14.6Z" />
    </Icon>
  )
}

export function IconLogOut(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9 21H5.5A2.5 2.5 0 0 1 3 18.5v-13A2.5 2.5 0 0 1 5.5 3H9" />
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
    </Icon>
  )
}

export function IconServer(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="7" rx="2" />
      <rect x="3" y="13" width="18" height="7" rx="2" />
      <path d="M7 7.5h.01" />
      <path d="M7 16.5h.01" />
    </Icon>
  )
}

export function IconMonitor(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8.5 20h7" />
      <path d="M12 16v4" />
    </Icon>
  )
}

export function IconFolder(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17Z" />
    </Icon>
  )
}

export function IconFolderOpen(props: IconProps) {
  return <Icon {...props}>
    <path d="M3 16.5V7a2 2 0 0 1 2-2h4l2 2h6.5a2 2 0 0 1 2 2v1" />
    <path d="M3 17.5 5.7 11a1.5 1.5 0 0 1 1.4-1h13a1 1 0 0 1 .9 1.4l-2.7 6.8a2 2 0 0 1-1.9 1.3H5a2 2 0 0 1-2-2Z" />
  </Icon>
}

export function IconPin(props: IconProps) {
  return <Icon {...props}>
    <path d="m14.8 3.3 5.9 5.9-2.4.7-3 4 .1 2.4-1.2 1.2-7.7-7.7 1.2-1.2 2.4.1 4-3Z" />
    <path d="m10.3 13.7-6.5 6.5" />
  </Icon>
}

export function IconArchive(props: IconProps) {
  return <Icon {...props}>
    <rect x="3" y="4" width="18" height="4.5" rx="1.2" />
    <path d="M4.5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-10M9.5 12H14.5" />
  </Icon>
}

export function IconRestore(props: IconProps) {
  return <Icon {...props}>
    <path d="M8 6.5 4 10.5l4 4M4.5 10.5H14a5.5 5.5 0 0 1 0 11" transform="translate(0 -2)" />
  </Icon>
}

export function IconCheck(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m4.5 12.5 5 5 10-11" />
    </Icon>
  )
}

export function IconAlertCircle(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5" />
      <path d="M12 16.5h.01" />
    </Icon>
  )
}

export function IconGlobe(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.5 12h17" />
      <path d="M12 3a14.5 14.5 0 0 1 0 18" />
      <path d="M12 3a14.5 14.5 0 0 0 0 18" />
    </Icon>
  )
}

export function IconMail(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="m3.5 7 8.5 6 8.5-6" />
    </Icon>
  )
}

export function IconLock(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
      <path d="M12 14.5v2" />
    </Icon>
  )
}

export function IconEye(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  )
}

export function IconEyeOff(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4.5 20 20.5" />
      <path d="M9.9 6c.7-.3 1.4-.5 2.1-.5 6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.3 3.2" />
      <path d="M6.3 7.8A16.7 16.7 0 0 0 2.5 12S6 18.5 12 18.5a9.7 9.7 0 0 0 4.1-.9" />
      <path d="M10.2 10.3a2.4 2.4 0 0 0 3.4 3.4" />
    </Icon>
  )
}

export function IconRefresh(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 5v6h-6" />
    </Icon>
  )
}

export function IconX(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m6 6 12 12" />
      <path d="M18 6 6 18" />
    </Icon>
  )
}

export function IconTerminal(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="m7.5 9.5 3 3-3 3" />
      <path d="M13 15.5h3.5" />
    </Icon>
  )
}

export function IconWrench(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M15 5.5a4 4 0 0 0-5.5 4.8l-4.4 4.4a2 2 0 0 0 2.8 2.8l4.4-4.4A4 4 0 0 0 17.1 7.6l-2.4 2.4-1.8-1.8Z" />
    </Icon>
  )
}

export function IconWifiOff(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 6.5 21 19" />
      <path d="M5 10.5a12 12 0 0 1 4-2.2" />
      <path d="M2.5 7.5a16 16 0 0 1 6-3" />
      <path d="M8.8 14.2a7 7 0 0 1 6.4.3" />
      <path d="M12 18.5h.01" />
    </Icon>
  )
}

export function IconMessageSquare(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M21 11.8a8.2 8.2 0 0 1-8.3 8.2 8.9 8.9 0 0 1-3.4-.7L4 21l1.7-4.6a8 8 0 0 1-1-3.9A8.2 8.2 0 0 1 12.8 4 8.2 8.2 0 0 1 21 11.8Z" />
    </Icon>
  )
}

export function IconInfo(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" />
    </Icon>
  )
}

export function IconChevronsUpDown(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m8 9 4-4 4 4" />
      <path d="m8 15 4 4 4-4" />
    </Icon>
  )
}

export function IconSearch(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m16.2 16.2 4.3 4.3" />
    </Icon>
  )
}

export function IconMic(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17.5V21" />
      <path d="M9 21h6" />
    </Icon>
  )
}

export function IconPaperclip(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M21 11.5 12.6 19.9a5 5 0 0 1-7.1-7.1l8.4-8.4a3.5 3.5 0 0 1 4.9 4.9l-8.4 8.4a2 2 0 0 1-2.8-2.8l7.8-7.8" />
    </Icon>
  )
}

export function IconCpu(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="6" y="6" width="12" height="12" rx="2.5" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
      <path d="M9 3v3" />
      <path d="M15 3v3" />
      <path d="M9 18v3" />
      <path d="M15 18v3" />
      <path d="M3 9h3" />
      <path d="M3 15h3" />
      <path d="M18 9h3" />
      <path d="M18 15h3" />
    </Icon>
  )
}

export function IconShield(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3 5 6v5c0 4.4 2.9 7.8 7 10 4.1-2.2 7-5.6 7-10V6Z" />
      <path d="m9 12 2 2 4-4" />
    </Icon>
  )
}

export function IconSettings(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 7h9" />
      <path d="M17 7h3" />
      <path d="M4 17h3" />
      <path d="M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </Icon>
  )
}

export function IconSmartphone(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
      <path d="M11 18.5h2" />
    </Icon>
  )
}

export function IconSparkle(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3.5 13.8 9 19 10.8 13.8 12.6 12 18l-1.8-5.4L5 10.8 10.2 9Z" />
    </Icon>
  )
}

export function IconDownload(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3.5v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M4 17v2.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V17" />
    </Icon>
  )
}

export function IconDownloadCircleFilled(props: IconProps) {
  return (
    <Icon {...props} stroke="none">
      <path fill="currentColor" fillRule="evenodd" d="M12 0a12 12 0 1 1 0 24 12 12 0 0 1 0-24ZM11.25 5.25a.75.75 0 0 1 1.5 0v6.44l2.47-2.47a.75.75 0 0 1 1.06 1.06l-3.75 3.75a.75.75 0 0 1-1.06 0l-3.75-3.75a.75.75 0 0 1 1.06-1.06l2.47 2.47ZM4.5 13a.75.75 0 0 1 1.5 0v3.5a1.25 1.25 0 0 0 1.25 1.25h9.5A1.25 1.25 0 0 0 18 16.5V13a.75.75 0 0 1 1.5 0v3.5a2.75 2.75 0 0 1-2.75 2.75h-9.5A2.75 2.75 0 0 1 4.5 16.5Z" />
    </Icon>
  )
}

export function IconList(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9 6h11" />
      <path d="M9 12h11" />
      <path d="M9 18h11" />
      <path d="M4 6h.01" />
      <path d="M4 12h.01" />
      <path d="M4 18h.01" />
    </Icon>
  )
}

export function IconGauge(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 18a9 9 0 1 1 16 0H4Z" />
      <path d="m12 13 4-4" />
      <circle cx="12" cy="13" r="1" />
    </Icon>
  )
}

export function IconDatabase(props: IconProps) {
  return (
    <Icon {...props}>
      <ellipse cx="12" cy="5.5" rx="8" ry="3.5" />
      <path d="M4 5.5v12c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5v-12M4 11.5c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5" />
    </Icon>
  )
}

export function IconClock(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V12l3 2" />
    </Icon>
  )
}

export function IconUsers(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19.5a5.5 5.5 0 0 1 11 0" />
      <path d="M15.5 5.6a3 3 0 0 1 0 5.8" />
      <path d="M17 14.4a5.2 5.2 0 0 1 3.5 5.1" />
    </Icon>
  )
}

export function BrandMark({ size = 28, className }: { size?: number; className?: string }) {
  // Only the standalone connection page ships without a sibling favicon.svg.
  const src = import.meta.env.MODE === 'mobile-connect' ? brandMarkUrl : './favicon.svg'
  return <img src={src} alt="" width={size} height={size} className={className} />
}
