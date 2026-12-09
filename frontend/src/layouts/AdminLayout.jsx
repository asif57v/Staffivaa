import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  Bell,
  X,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  HardHat,
  LogOut,
  Mail,
  Menu,
  PanelLeftClose,
  PanelLeft,
  Search,
  User,
} from 'lucide-react'
import { useAuth } from '../hooks/useAuth.js'
import { ADMIN_NAV_SECTIONS, getAdminTitle } from '../config/adminNavigation.js'
import { appSpring } from '../components/app/appMotion.js'
import { GlassPanel } from '../components/ui/GlassPanel.jsx'
import { adminInitials, formatLastLoginDisplay, formatLastLoginRelative } from '../lib/formatAdminLastLogin.js'
import { listenForNativeFcmToken, syncPushToken } from '../lib/pushSync.js'
import { isRoleMatch } from '../lib/roleUtils.js'
import { useDispatch } from 'react-redux'
import toast from 'react-hot-toast'
import { connectSocket } from '../services/socket.js'
import {
  bindAdminRingUnlock,
  isAdminRingUnlocked,
  onAdminRingStateChange,
  playAdminRing,
  unlockAdminRing,
} from '../lib/adminRingSound.js'
import {
  workforceApi,
  useGetNotificationsQuery,
  useMarkNotificationReadMutation,
  useMarkAllNotificationsReadMutation,
  useMarkNotificationsReadByTypesMutation,
  useDeleteNotificationMutation,
  useSearchModulesQuery,
  useGetAdminDashboardStatsQuery
} from '../store/api/workforceApi.js'

const STORAGE_KEY = 'lc-admin-sidebar-hidden'

// Notification types shown as a sidebar badge for a page; opening the page marks them read.
const ROUTE_NOTIFICATION_TYPES = {
  '/admin/refunds': ['REFUND_REQUESTED'],
  '/admin/enterprise-withdrawals': ['WITHDRAWAL_REQUESTED'],
  '/admin/client-requests': ['CORPORATE_CLIENT_REQUEST'],
  '/admin/individual-bookings': ['INDIVIDUAL_BOOKING_PENDING'],
  '/admin/enterprise-requests': ['ENTERPRISE_DIRECT_REQUEST'],
  '/admin/reports': ['SUPPORT_TICKET_CREATED'],
  '/admin/business-verification': ['VENDOR_VERIFICATION_SUBMITTED', 'CORPORATE_VERIFICATION_SUBMITTED'],
}

// These notification types already show their own toast via a dedicated socket event.
const NOTIF_TYPES_WITH_OWN_TOAST = new Set(['CORPORATE_CLIENT_REQUEST', 'ENTERPRISE_DIRECT_REQUEST'])

// `admin_notification` events that are just the result of an admin's own action — refresh data, no ring.
const SILENT_ADMIN_EVENT_TYPES = new Set(['SALARY_RELEASED_SUCCESS', 'PAYROLL_PAYMENT_VERIFIED'])

/**
 * OS-level notification that also works on mobile browsers: Android Chrome throws on `new Notification()`
 * ("Illegal constructor") and only allows ServiceWorkerRegistration.showNotification; iOS Safari has no
 * `Notification` at all unless the site is installed to the home screen.
 */
function showSystemNotification(title, body, tag) {
  try {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return
    if (Notification.permission !== 'granted') return
    const options = { body, icon: '/favicon.svg', badge: '/favicon.svg', tag: tag || undefined, vibrate: [300, 150, 300] }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (reg) return reg.showNotification(title, options)
          return new Notification(title, options)
        })
        .catch(() => {})
      return
    }
    new Notification(title, options)
  } catch {
    /* notifications unsupported/blocked — the toast + ring still show */
  }
}

export function AdminLayout() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const dispatch = useDispatch()
  const { user, token, logout } = useAuth()
  const reduce = useReducedMotion()

  // Chrome blocks sound until the admin clicks the page at least once after loading it. Show a banner until then.
  const [ringUnlocked, setRingUnlocked] = useState(() => isAdminRingUnlocked())
  useEffect(() => {
    setRingUnlocked(isAdminRingUnlocked())
    return onAdminRingStateChange(setRingUnlocked)
  }, [])

  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [mobileOpen, setMobileOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [notifOpen, setNotifOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)

  // Search query states
  const [searchQuery, setSearchQuery] = useState('')
  const { data: searchResults } = useSearchModulesQuery({ q: searchQuery }, { skip: !searchQuery })

  // Notifications API queries
  const { data: notifData } = useGetNotificationsQuery(undefined, { skip: !user })
  const [markRead] = useMarkNotificationReadMutation()
  const [markAllRead] = useMarkAllNotificationsReadMutation()
  const [markReadByTypes] = useMarkNotificationsReadByTypesMutation()
  const [deleteNotif] = useDeleteNotificationMutation()

  // Opening a page clears its unread notifications (badge disappears, like other apps).
  useEffect(() => {
    const route = Object.keys(ROUTE_NOTIFICATION_TYPES).find((r) => pathname.startsWith(r))
    if (!route || !notifData?.notifications) return
    const types = ROUTE_NOTIFICATION_TYPES[route]
    if (notifData.notifications.some((n) => !n.isRead && types.includes(n.type))) {
      markReadByTypes(types)
    }
  }, [pathname, notifData, markReadByTypes])

  // Socket setup
  useEffect(() => {
    if (!user || !token) return

    const socket = connectSocket(user, token)

    const handleDashboardUpdate = () => {
      console.log('[Socket] Refreshing admin caches...')
      dispatch(
        workforceApi.util.invalidateTags([
          'AdminRequests',
          'Assignments',
          'Attendance',
          'Invoices',
          'AdminPricing',
          'SystemPricing',
          'BusinessVerification',
          'AdminDashboard',
          'Notifications',
          'AuditLogs',
          'Tickets',
        ])
      )
    }

    socket.on('dashboard:updated', handleDashboardUpdate)
    socket.on('booking:updated', handleDashboardUpdate)
    socket.on('attendance:updated', handleDashboardUpdate)
    socket.on('wallet:updated', handleDashboardUpdate)

    // Ring on every incoming request/alert for admin: individual user, corporate, enterprise,
    // vendor, labour KYC, withdrawals, refunds, payments… Only results of the admin's own actions stay silent.
    bindAdminRingUnlock()
    const refreshCounts = () => dispatch(workforceApi.util.invalidateTags(['AdminDashboard', 'Notifications']))
    const ringAndRefresh = () => {
      playAdminRing()
      refreshCounts()
    }

    const onNotificationNew = (newNotif) => {
      ringAndRefresh()
      // Corporate / enterprise requests already get a dedicated toast from their own events below.
      if (!NOTIF_TYPES_WITH_OWN_TOAST.has(newNotif?.type)) {
        toast(newNotif?.body ? `${newNotif.title}: ${newNotif.body}` : newNotif?.title || 'New notification', {
          icon: '🔔',
          id: `notif-${newNotif?._id || newNotif?.title}`,
          duration: 6000,
        })
      }
      showSystemNotification(newNotif?.title || 'Staffivaa', newNotif?.body || '', `notif-${newNotif?._id || ''}`)
    }
    const onIndividualRequest = () => ringAndRefresh()
    const onCorporateRequest = (payload) => {
      ringAndRefresh()
      toast(`New corporate request ${payload?.reference || ''} from ${payload?.clientName || 'a client'}`, {
        icon: '🏢',
        id: `corp-${payload?.requestId}`,
      })
    }
    // Enterprise daily/hourly requests + their payments: live refresh over socket.io (no polling).
    const refreshEnterpriseDirect = () =>
      dispatch(workforceApi.util.invalidateTags(['AdminEnterpriseDirectRequests', 'DirectPayments', 'EnterpriseJobs']))
    const onAdminNotification = (payload) => {
      refreshEnterpriseDirect()
      if (SILENT_ADMIN_EVENT_TYPES.has(payload?.type)) {
        refreshCounts()
        return
      }
      ringAndRefresh()
      toast(payload?.message || 'New enterprise update', {
        icon: '📥',
        id: `admin-${payload?.type}-${payload?.jobId || payload?.message}`,
      })
    }
    const onVendorAlert = (notif) => {
      ringAndRefresh()
      toast(notif?.body || notif?.title || 'New vendor request', { icon: '🧰', id: `vendor-${notif?._id}` })
    }
    const onQuotationResponse = () => ringAndRefresh()

    socket.on('notification:new', onNotificationNew)
    socket.on('individual_booking_pending', onIndividualRequest)
    socket.on('corporate_client_request_created', onCorporateRequest)
    socket.on('admin_notification', onAdminNotification)
    socket.on('new_notification', onVendorAlert)
    socket.on('corporate_responded_quotation', onQuotationResponse)
    socket.on('enterprise_direct_updated', refreshEnterpriseDirect)
    socket.on('enterprise_jobs_updated', refreshEnterpriseDirect)

    return () => {
      socket.off('notification:new', onNotificationNew)
      socket.off('individual_booking_pending', onIndividualRequest)
      socket.off('corporate_client_request_created', onCorporateRequest)
      socket.off('admin_notification', onAdminNotification)
      socket.off('new_notification', onVendorAlert)
      socket.off('corporate_responded_quotation', onQuotationResponse)
      socket.off('enterprise_direct_updated', refreshEnterpriseDirect)
      socket.off('enterprise_jobs_updated', refreshEnterpriseDirect)
      socket.off('dashboard:updated', handleDashboardUpdate)
      socket.off('booking:updated', handleDashboardUpdate)
      socket.off('attendance:updated', handleDashboardUpdate)
      socket.off('wallet:updated', handleDashboardUpdate)
    }
  }, [user, token, dispatch])

  const profileRef = useRef(null)
  const notifRef = useRef(null)

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, collapsed ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [collapsed])

  useEffect(() => {
    document.body.classList.add('admin-mode')
    return () => document.body.classList.remove('admin-mode')
  }, [])

  const { data: stats } = useGetAdminDashboardStatsQuery(undefined, {
    skip: !user || user.role !== 'admin'
  })

  const [lastSeen, setLastSeen] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('admin_nav_last_seen')) || {}
    } catch {
      return {}
    }
  })

  useEffect(() => {
    if (!stats) return
    
    let updated = { ...lastSeen }
    let changed = false

    const updateSeen = (key, val) => {
      if (updated[key] !== val) {
        updated[key] = val
        changed = true
      }
    }

    if (pathname === '/admin/business-verification' || pathname === '/admin/labour') {
      updateSeen('pendingKyc', stats.pendingKyc || 0)
    }
    if (pathname === '/admin/users') {
      updateSeen('newUsersToday', stats.newUsersToday || 0)
    }
    if (pathname === '/admin/bookings') {
      updateSeen('pendingRequests', stats.pendingRequests || 0)
    }
    if (pathname === '/admin/wallet') {
      updateSeen('pendingSettlementCount', stats.pendingSettlementCount || 0)
    }
    if (pathname === '/admin/reports') {
      updateSeen('supportTickets', stats.supportTickets || 0)
    }
    if (pathname === '/admin/refunds') {
      updateSeen('pendingRefundsCount', stats.pendingRefundsCount || 0)
    }
    if (pathname === '/admin/enterprise-withdrawals') {
      updateSeen('pendingWithdrawalsCount', stats.pendingWithdrawalsCount || 0)
    }
    if (pathname === '/admin/individual-bookings') {
      updateSeen('pendingIndividualBookings', stats.pendingIndividualBookings || 0)
    }
    if (pathname === '/admin/client-requests') {
      updateSeen('pendingClientRequests', stats.pendingClientRequests || 0)
    }
    if (pathname === '/admin/enterprise-requests') {
      updateSeen('pendingEnterpriseDirectRequests', stats.pendingEnterpriseDirectRequests || 0)
    }

    if ((stats.pendingKyc || 0) < (updated.pendingKyc || 0)) updateSeen('pendingKyc', stats.pendingKyc || 0)
    if ((stats.newUsersToday || 0) < (updated.newUsersToday || 0)) updateSeen('newUsersToday', stats.newUsersToday || 0)
    if ((stats.pendingRequests || 0) < (updated.pendingRequests || 0)) updateSeen('pendingRequests', stats.pendingRequests || 0)
    if ((stats.pendingSettlementCount || 0) < (updated.pendingSettlementCount || 0)) updateSeen('pendingSettlementCount', stats.pendingSettlementCount || 0)
    if ((stats.supportTickets || 0) < (updated.supportTickets || 0)) updateSeen('supportTickets', stats.supportTickets || 0)
    if ((stats.pendingRefundsCount || 0) < (updated.pendingRefundsCount || 0)) updateSeen('pendingRefundsCount', stats.pendingRefundsCount || 0)
    if ((stats.pendingWithdrawalsCount || 0) < (updated.pendingWithdrawalsCount || 0)) updateSeen('pendingWithdrawalsCount', stats.pendingWithdrawalsCount || 0)
    if ((stats.pendingIndividualBookings || 0) < (updated.pendingIndividualBookings || 0)) updateSeen('pendingIndividualBookings', stats.pendingIndividualBookings || 0)
    if ((stats.pendingClientRequests || 0) < (updated.pendingClientRequests || 0)) updateSeen('pendingClientRequests', stats.pendingClientRequests || 0)
    if ((stats.pendingEnterpriseDirectRequests || 0) < (updated.pendingEnterpriseDirectRequests || 0)) updateSeen('pendingEnterpriseDirectRequests', stats.pendingEnterpriseDirectRequests || 0)

    if (changed) {
      setLastSeen(updated)
      localStorage.setItem('admin_nav_last_seen', JSON.stringify(updated))
    }
  }, [pathname, stats, lastSeen])

  useEffect(() => {
    setMobileOpen(false)
    setProfileOpen(false)
    setNotifOpen(false)
    setSearchOpen(false)
  }, [pathname])

  // --- FCM Token Auto-sync & Foreground Listener ---
  useEffect(() => {
    if (!user || !token) return

    // Admin must always have a live push token on the server — that is the only way the phone gets the
    // alert while it is locked / the browser is in the background. Re-send it on every load and whenever
    // the admin comes back to the tab, instead of trusting the local "already synced" cache.
    const resyncPush = () =>
      syncPushToken({ accessToken: token, role: user?.role, userId: user?._id, forceUpload: true }).catch((err) =>
        console.error('FCM sync failed in AdminLayout:', err),
      )
    resyncPush()
    let lastResyncAt = Date.now()
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastResyncAt < 60_000) return
      lastResyncAt = Date.now()
      resyncPush()
    }
    document.addEventListener('visibilitychange', onVisible)

    const stopNativeListener = listenForNativeFcmToken(() => {
      syncPushToken({
        accessToken: token,
        role: user?.role,
        userId: user?._id,
        force: true,
      }).catch((err) => console.error('FCM native sync failed in AdminLayout:', err))
    })

    const handleFcmMessage = (event) => {
      const payload = event.detail
      const targetUserId = payload?.data?.targetUserId ? String(payload.data.targetUserId) : '';
      const currentUserId = user?._id ? String(user._id) : '';
      const targetRole = payload?.data?.recipientRole || payload?.data?.role || '';
      const currentRole = user?.role || '';

      const isOtherUser = Boolean(targetUserId && currentUserId && targetUserId !== currentUserId);
      const isWrongRole = Boolean(targetRole && currentRole && !isRoleMatch(targetRole, currentRole));

      if (isOtherUser || isWrongRole) {
        console.log(`[AdminLayout Push] Dropped cross-role / cross-user push: targetRole=${targetRole}, currentRole=${currentRole}`);
        return;
      }
      // Ring here too, in case the socket event did not arrive. playAdminRing() ignores repeat calls while it is already ringing.
      if (!SILENT_ADMIN_EVENT_TYPES.has(String(payload?.data?.type || '').toUpperCase())) playAdminRing()
      // iOS Safari (outside an installed PWA) has no `Notification` global at all — guard before touching it.
      if (payload?.notification && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.ready.then((registration) => {
            registration.showNotification(payload.notification.title || 'Staffivaa Admin', {
              body: payload.notification.body || '',
              icon: '/favicon.svg',
              badge: '/favicon.svg',
              requireInteraction: false,
              tag: 'staffivaa-fcm-notification', // Collapse duplicates if multiple tabs are open
              data: payload.data || {},
            })
          })
        }
      }
    }

    window.addEventListener('fcm-foreground-message', handleFcmMessage)

    const handleServiceWorkerMessage = (event) => {
      if (event.data && event.data.type === 'NAVIGATE_TO_URL' && event.data.url) {
        navigate(event.data.url)
      }
      // The tab is in the background, so the push went to the service worker, which can't play audio and asks this tab to ring.
      if (event.data && event.data.type === 'ADMIN_RING') {
        if (!SILENT_ADMIN_EVENT_TYPES.has(String(event.data.data?.type || '').toUpperCase())) {
          playAdminRing()
          dispatch(workforceApi.util.invalidateTags(['AdminDashboard', 'Notifications']))
        }
      }
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage)
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      stopNativeListener()
      window.removeEventListener('fcm-foreground-message', handleFcmMessage)
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage)
      }
    }
  }, [user?._id, user?.role, token, navigate, dispatch])
  useEffect(() => {
    function handlePointerDown(e) {
      if (profileRef.current && !profileRef.current.contains(e.target)) setProfileOpen(false)
      if (notifRef.current && !notifRef.current.contains(e.target)) setNotifOpen(false)
    }
    function handleKey(e) {
      if (e.key === 'Escape') {
        setProfileOpen(false)
        setNotifOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKey)
    }
  }, [])

  const title = getAdminTitle(pathname)

  async function handleLogout() {
    setProfileOpen(false)
    await logout()
    navigate('/admin/login', { replace: true })
  }

  const displayName = user?.fullName?.trim() || user?.email?.split('@')[0] || 'Administrator'
  const displayEmail = user?.email || '—'
  const lastLoginRaw = user?.lastLoginAt
  const lastLoginShort = formatLastLoginRelative(lastLoginRaw)
  const lastLoginFull = formatLastLoginDisplay(lastLoginRaw)
  const initials = adminInitials(user)

  const sidebarInner = (
    <>
      <div
        className={`relative flex h-17 shrink-0 items-center border-b border-slate-200/70 bg-linear-to-b from-slate-50/90 to-white px-3 ${collapsed ? 'sm:justify-center' : 'justify-between gap-2'}`}
      >
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-linear-to-r from-brand/25 via-slate-200/60 to-transparent" aria-hidden />
        <Link
          to="/admin"
          className={`relative z-10 flex min-w-0 items-center gap-2.5 rounded-xl px-1.5 py-1.5 transition hover:bg-slate-100/50 ${collapsed ? 'sm:justify-center' : ''}`}
          title="Dashboard"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px] bg-gradient-to-br from-[#FFD100] to-[#FFB300] text-white shadow-[0_8px_20px_-6px_rgba(255,209,0,0.45)] ring-1 ring-white/50 p-1.5 overflow-hidden">
            <img src="/logo-transparent.png" alt="Staffivaa Logo" className="h-full w-full object-contain brightness-0 invert" aria-hidden />
          </span>
          <span className={`min-w-0 truncate pt-0.5 ${collapsed ? 'sm:sr-only' : ''}`}>
            <span className="block text-[22px] leading-none font-black tracking-tight text-[#FFD100]" style={{ textShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>Staffivaa</span>
          </span>
        </Link>
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="relative z-10 hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200/90 bg-white text-slate-500 shadow-sm transition hover:border-brand/35 hover:text-brand min-[768px]:flex"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeft className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200/90 bg-white text-slate-500 shadow-sm min-[768px]:hidden"
          aria-label="Close menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2.5 py-4 scrollbar-thin [scrollbar-color:rgba(148,163,184,0.5)_transparent]"
        aria-label="Admin navigation"
      >
        {ADMIN_NAV_SECTIONS.map((section, si) => (
          <div
            key={section.title ?? 'main'}
            className={`${si > 0 ? 'mt-5 border-t border-slate-100 pt-5' : ''} mb-1 last:mb-0`}
          >
            {section.title ? (
              <div className={`mb-2.5 flex items-center gap-2 px-3 ${collapsed ? 'min-[768px]:hidden' : ''}`}>
                <span className="h-px w-4 shrink-0 rounded-full bg-brand/40" aria-hidden />
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">{section.title}</p>
              </div>
            ) : null}
            <ul className="space-y-1">
              {section.items.map(({ to, label, icon: Icon, end }) => {
                let badgeCount = 0
                if (stats) {
                  if (to === '/admin/business-verification' || to === '/admin/labour') badgeCount = Math.max(0, (stats.pendingKyc || 0) - (lastSeen.pendingKyc || 0))
                  else if (to === '/admin/users') badgeCount = Math.max(0, (stats.newUsersToday || 0) - (lastSeen.newUsersToday || 0))
                  else if (to === '/admin/bookings') badgeCount = Math.max(0, (stats.pendingRequests || 0) - (lastSeen.pendingRequests || 0))
                  else if (to === '/admin/wallet') badgeCount = Math.max(0, (stats.pendingSettlementCount || 0) - (lastSeen.pendingSettlementCount || 0))
                  else if (to === '/admin/reports') badgeCount = Math.max(0, (stats.supportTickets || 0) - (lastSeen.supportTickets || 0))
                  else if (to === '/admin/refunds') badgeCount = Math.max(0, (stats.pendingRefundsCount || 0) - (lastSeen.pendingRefundsCount || 0))
                  else if (to === '/admin/enterprise-withdrawals') badgeCount = Math.max(0, (stats.pendingWithdrawalsCount || 0) - (lastSeen.pendingWithdrawalsCount || 0))
                  else if (to === '/admin/individual-bookings') badgeCount = Math.max(0, (stats.pendingIndividualBookings || 0) - (lastSeen.pendingIndividualBookings || 0))
                  else if (to === '/admin/client-requests') badgeCount = Math.max(0, (stats.pendingClientRequests || 0) - (lastSeen.pendingClientRequests || 0))
                  else if (to === '/admin/enterprise-requests') badgeCount = Math.max(0, (stats.pendingEnterpriseDirectRequests || 0) - (lastSeen.pendingEnterpriseDirectRequests || 0))
                }
                
                // Count unread notifications matching target route
                if (notifData?.notifications) {
                  const unreadMatching = notifData.notifications.filter(n => {
                    return !n.isRead && ROUTE_NOTIFICATION_TYPES[to]?.includes(n.type)
                  }).length
                  badgeCount = Math.max(badgeCount, unreadMatching)
                }

                if (pathname.startsWith(to)) {
                  badgeCount = 0
                }

                return (
                <li key={to}>
                  <NavLink
                    to={to}
                    end={Boolean(end)}
                    title={label}
                    className={({ isActive }) =>
                      `group relative flex items-center gap-3 rounded-xl py-2.5 text-sm font-semibold transition duration-200 md:px-2 ${
                        collapsed ? 'sm:justify-center md:px-0' : 'px-3'
                      } ${
                        isActive
                          ? 'bg-linear-to-r from-brand/12 to-emerald-50/50 text-slate-900 shadow-[inset_0_0_0_1px_rgba(28,175,98,0.12)]'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      } ${!collapsed && isActive ? 'before:absolute before:left-0 before:top-1/2 before:h-8 before:w-1 before:-translate-y-1/2 before:rounded-r-full before:bg-brand before:shadow-[2px_0_12px_-2px_rgba(28,175,98,0.5)]' : ''} ${
                        collapsed && isActive ? 'md:ring-2 md:ring-brand/25 md:ring-offset-2 md:ring-offset-white' : ''
                      }`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <div className="relative">
                          <span
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl shadow-sm ring-1 transition ${
                              isActive
                                ? 'bg-white text-brand ring-brand/25 shadow-[0_4px_14px_-8px_rgba(28,175,98,0.35)]'
                                : 'bg-white text-slate-500 ring-slate-200/85 group-hover:text-brand group-hover:ring-brand/20'
                            }`}
                          >
                            <Icon className="h-[18px] w-[18px]" aria-hidden />
                          </span>
                          {badgeCount > 0 && (
                            <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white shadow-[0_0_0_2px_white] ring-1 ring-inset ring-rose-600/20">
                              {badgeCount}
                            </span>
                          )}
                        </div>
                        <span className={`min-w-0 flex-1 truncate ${collapsed ? 'sm:sr-only' : ''}`}>{label}</span>
                        {!collapsed ? (
                          <ChevronRight
                            className={`h-4 w-4 shrink-0 transition ${isActive ? 'translate-x-0 text-brand opacity-100' : 'text-slate-300 opacity-0 group-hover:translate-x-0.5 group-hover:opacity-100'}`}
                            aria-hidden
                          />
                        ) : null}
                      </>
                    )}
                  </NavLink>
                </li>
              )})}
            </ul>
          </div>
        ))}
      </nav>


    </>
  )

  const sidebarClassName = `
    flex h-dvh max-h-dvh shrink-0 flex-col overflow-hidden border-r border-slate-200/80 bg-white shadow-[6px_0_32px_-12px_rgba(15,23,42,0.1)] transition-[transform,width] duration-300 ease-out
    w-[min(18rem,88vw)] max-[767px]:max-w-[18rem]
    ${collapsed ? 'md:w-19' : 'md:w-64'}
    fixed inset-y-0 left-0 z-50 md:relative md:z-20
    ${mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
  `

  return (
    <div className="flex h-dvh w-full bg-slate-50/50 text-slate-900">
      {mobileOpen ? (
        <button
          type="button"
          aria-label="Close menu"
          className="fixed inset-0 z-[65] bg-slate-900/40 backdrop-blur-[1px] min-[768px]:hidden"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}
      <aside
        className={`relative z-[60] flex flex-col border-r border-slate-200/80 bg-white transition-all duration-300 ${collapsed ? 'min-[768px]:hidden' : 'w-72'} max-[767px]:fixed max-[767px]:inset-y-0 max-[767px]:left-0 max-[767px]:z-[70] max-[767px]:h-dvh max-[767px]:w-[min(18rem,86vw)] max-[767px]:shadow-2xl max-[767px]:transition-transform ${mobileOpen ? '' : 'max-[767px]:-translate-x-full'}`}
      >
        {sidebarInner}
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="relative z-30 flex h-17 shrink-0 items-center gap-4 max-[767px]:gap-2 border-b border-slate-200/70 bg-white/80 px-6 max-[767px]:px-3 shadow-[0_8px_30px_-18px_rgba(15,23,42,0.12)] backdrop-blur-xl">
          <button
            type="button"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200/70 bg-white text-slate-600 shadow-sm min-[768px]:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
          <button
            type="button"
            className="hidden h-11 w-11 items-center justify-center rounded-xl border border-slate-200/70 bg-white text-slate-600 shadow-sm transition hover:border-brand/30 hover:shadow-md min-[768px]:flex"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <PanelLeft className="h-5 w-5" /> : <ChevronLeft className="h-5 w-5" />}
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-6 max-[767px]:gap-3">
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center text-sm text-slate-500 font-medium">
              <Link to="/admin" className={`hover:text-slate-900 transition ${pathname !== '/admin' ? 'max-[767px]:hidden' : ''}`}>Admin</Link>
              {pathname !== '/admin' && (
                <>
                  <ChevronRight className="h-4 w-4 mx-1 text-slate-400 max-[767px]:hidden" />
                  <span className="truncate text-slate-900 font-semibold">{title}</span>
                </>
              )}
            </nav>

            <div className={`relative flex-1 max-w-md ml-auto mr-4 ${searchOpen ? 'max-[767px]:absolute max-[767px]:inset-x-0 max-[767px]:top-full max-[767px]:z-40 max-[767px]:m-0 max-[767px]:max-w-none max-[767px]:border-b max-[767px]:border-slate-200/70 max-[767px]:bg-white max-[767px]:p-3 max-[767px]:shadow-lg' : 'max-[767px]:hidden'}`}>
              <div className="absolute inset-y-0 left-0 pl-3 max-[767px]:left-3 flex items-center pointer-events-none">
                <Search className="h-4 w-4 text-slate-400" />
              </div>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="block w-full pl-10 pr-3 py-2 border border-slate-200/80 rounded-xl leading-5 bg-slate-50/50 placeholder-slate-400 focus:outline-none focus:bg-white focus:ring-2 focus:ring-brand/30 focus:border-brand/40 sm:text-sm transition-all"
                placeholder="Search bookings, users, or modules..."
              />
              {searchQuery && searchResults?.results && (
                <div className="absolute left-0 right-0 mt-2 max-h-80 overflow-y-auto bg-white border border-slate-200 rounded-xl shadow-xl z-50 p-2 scrollbar-thin">
                  {Object.entries(searchResults.results).every(([_, list]) => !list.length) ? (
                    <p className="text-xs text-slate-500 p-2 text-center">No results found for "{searchQuery}"</p>
                  ) : (
                    Object.entries(searchResults.results).map(([category, items]) => {
                      if (!items.length) return null;
                      return (
                        <div key={category} className="mb-2">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-2 py-1">{category}</p>
                          <ul className="space-y-0.5">
                            {items.map((item) => (
                              <li key={item.id}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSearchQuery('')
                                    navigate(item.url)
                                  }}
                                  className="w-full text-left px-2 py-1.5 hover:bg-slate-50 rounded-lg transition text-xs"
                                >
                                  <p className="font-semibold text-slate-800">{item.title}</p>
                                  <p className="text-[10px] text-slate-500">{item.subtitle}</p>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 md:gap-3">
            <button
              type="button"
              onClick={() => setSearchOpen((o) => !o)}
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200/70 bg-white text-slate-600 shadow-sm min-[768px]:hidden"
              aria-label="Search"
              aria-expanded={searchOpen}
            >
              {searchOpen ? <X className="h-5 w-5" /> : <Search className="h-5 w-5" />}
            </button>
            <div className="relative" ref={notifRef}>
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o)
                  setProfileOpen(false)
                }}
                className="relative flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200/70 bg-white text-slate-600 shadow-sm transition hover:border-brand/25 hover:text-brand hover:shadow-md"
                aria-expanded={notifOpen}
                aria-haspopup="true"
                aria-label="Notifications"
              >
                <Bell className="h-5 w-5" aria-hidden />
                {notifData?.unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-rose-500 text-[10px] font-bold text-white shadow-sm ring-2 ring-white">
                    {notifData.unreadCount}
                  </span>
                )}
              </button>
              <AnimatePresence>
                {notifOpen ? (
                  <motion.div
                    initial={reduce ? false : { opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={reduce ? undefined : { opacity: 0, y: 4, scale: 0.98 }}
                    transition={{ duration: 0.18 }}
                    className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-[22rem] origin-top-right max-[767px]:fixed max-[767px]:inset-x-3 max-[767px]:top-[4.5rem] max-[767px]:w-auto"
                  >
                    <GlassPanel className="p-0 overflow-hidden shadow-xl ring-1 ring-slate-200/60 max-h-[30rem] flex flex-col">
                      <div className="flex items-center justify-between border-b border-slate-100 bg-linear-to-br from-slate-50/95 to-white px-4 py-3">
                        <p className="text-sm font-bold text-slate-900">Notifications ({notifData?.unreadCount || 0})</p>
                        {notifData?.unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={() => markAllRead()}
                            className="text-xs font-bold text-brand hover:underline"
                          >
                            Mark all read
                          </button>
                        )}
                      </div>
                      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 scrollbar-thin max-h-[22rem]">
                        {!notifData?.notifications || notifData.notifications.length === 0 ? (
                          <p className="text-xs text-slate-500 p-4 text-center">No new notifications.</p>
                        ) : (
                          notifData.notifications.map((n) => {
                            const getNotificationUrl = (item) => {
                              if (item.type?.includes('SHIFT') || item.type?.includes('ATTENDANCE')) return '/admin/attendance'
                              if (item.type?.includes('PAYMENT') || item.type?.includes('INVOICE') || item.type?.includes('PAYROLL')) return '/admin/enterprise-payroll'
                              if (item.type.startsWith('KYC')) return '/admin/business-verification'
                              if (item.type === 'INDIVIDUAL_BOOKING_PENDING') return '/admin/individual-bookings'
                              if (item.type.startsWith('BOOKING')) return '/admin/bookings'
                              if (item.type.startsWith('REFUND')) return '/admin/refunds'
                              if (item.type.startsWith('WITHDRAWAL')) return '/admin/enterprise-withdrawals'
                              if (item.type.startsWith('SETTLEMENT')) return '/admin/wallet'
                              if (item.type === 'SUPPORT_TICKET_CREATED') return '/admin/reports'
                              if (item.type === 'PRICING_CHANGED') return '/admin/pricing'
                              if (item.type === 'CORPORATE_CLIENT_REQUEST') return '/admin/client-requests'
                              if (item.type === 'ENTERPRISE_DIRECT_REQUEST') return '/admin/enterprise-requests'
                              return '/admin'
                            }

                            return (
                              <div
                                key={n._id}
                                className={`flex items-start gap-2 p-3 transition hover:bg-slate-50/80 ${!n.isRead ? 'bg-emerald-50/20' : ''}`}
                              >
                                <div
                                  className="flex-1 text-left cursor-pointer"
                                  onClick={async () => {
                                    if (!n.isRead) {
                                      await markRead(n._id)
                                    }
                                    setNotifOpen(false)
                                    navigate(getNotificationUrl(n))
                                  }}
                                >
                                  <p className={`text-xs font-semibold ${!n.isRead ? 'text-slate-900 font-bold' : 'text-slate-700'}`}>
                                    {n.title}
                                  </p>
                                  <p className="text-[11px] text-slate-500 mt-0.5">{n.body}</p>
                                  <p className="text-[9px] text-slate-400 mt-1">
                                    {new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                  </p>
                                </div>
                                <div className="flex flex-col gap-1 items-end shrink-0">
                                  {!n.isRead && (
                                    <button
                                      type="button"
                                      onClick={() => markRead(n._id)}
                                      className="text-[10px] text-brand hover:underline font-bold"
                                      title="Mark as read"
                                    >
                                      Read
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => deleteNotif(n._id)}
                                    className="text-[10px] text-rose-600 hover:underline"
                                    title="Delete"
                                  >
                                    Delete
                                  </button>
                                </div>
                              </div>
                            )
                          })
                        )}
                      </div>
                    </GlassPanel>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>

            <div className="relative" ref={profileRef}>
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((o) => !o)
                  setNotifOpen(false)
                }}
                className="flex items-center gap-2 rounded-2xl border border-slate-200/70 bg-white py-1 pl-1 pr-2 shadow-sm transition hover:border-brand/25 hover:shadow-md md:pr-3"
                aria-expanded={profileOpen}
                aria-haspopup="true"
                aria-label="Account menu"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-linear-to-br from-brand-bright to-brand text-xs font-black text-white shadow-inner ring-2 ring-white">
                  {initials}
                </span>
                <div className="min-w-0 text-left max-[767px]:hidden">
                  <p className="truncate text-sm font-bold text-slate-900">{displayName}</p>
                  <p className="truncate text-[11px] font-medium text-slate-500">{displayEmail}</p>
                </div>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-slate-400 transition max-[767px]:hidden ${profileOpen ? '-rotate-180' : ''}`}
                  aria-hidden
                />
              </button>

              <AnimatePresence>
                {profileOpen ? (
                  <motion.div
                    initial={reduce ? false : { opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={reduce ? undefined : { opacity: 0, y: 4, scale: 0.98 }}
                    transition={{ duration: 0.18 }}
                    className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-[min(calc(100vw-2rem),19rem)] origin-top-right"
                  >
                    <GlassPanel className="overflow-hidden p-0 shadow-xl ring-1 ring-slate-200/60">
                      <div className="border-b border-slate-100 bg-linear-to-br from-slate-50/95 to-white px-4 py-4">
                        <div className="flex items-center gap-3">
                          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-linear-to-br from-brand-bright to-brand text-sm font-black text-white shadow-lg ring-4 ring-white/80">
                            {initials}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-bold text-slate-900">{displayName}</p>
                            <p className="mt-0.5 flex items-center gap-1 truncate text-xs font-medium text-slate-600">
                              <Mail className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
                              {displayEmail}
                            </p>
                          </div>
                        </div>
                        {lastLoginFull ? (
                          <p className="mt-3 flex items-center gap-2 rounded-xl bg-white/70 px-3 py-2 text-[11px] font-semibold text-slate-600 ring-1 ring-slate-100">
                            <Clock className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden />
                            Last login: {lastLoginFull}
                          </p>
                        ) : (
                          <p className="mt-3 text-[11px] font-medium text-slate-500">Last login not available yet.</p>
                        )}
                      </div>
                      <div className="p-2">
                        <button
                          type="button"
                          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                          onClick={() => setProfileOpen(false)}
                        >
                          <User className="h-4 w-4 text-slate-400" aria-hidden />
                          Profile settings
                          <span className="ml-auto text-[10px] font-bold uppercase text-slate-400">Soon</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleLogout}
                          className="mt-1 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-bold text-rose-700 transition hover:bg-rose-50"
                        >
                          <LogOut className="h-4 w-4" aria-hidden />
                          Log out
                        </button>
                      </div>
                    </GlassPanel>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          </div>
        </header>

        {!ringUnlocked ? (
          <button
            type="button"
            onClick={() => unlockAdminRing().then(setRingUnlocked)}
            className="flex w-full shrink-0 items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100"
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            Ring sound is off. Chrome needs one click before it can ring for new requests. Click here to turn it on.
          </button>
        ) : null}

        <main
          className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4 md:p-6 lg:p-8"
          data-lenis-prevent="true"
          style={{ overscrollBehavior: 'contain' }}
        >
          <motion.div
            key={pathname}
            initial={reduce ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduce ? { duration: 0 } : appSpring}
          >
            <Outlet />
          </motion.div>
        </main>
      </div>
    </div>
  )
}
