export type ModuleId =
  | 'front-desk'
  | 'housekeeping-ops'
  | 'finance-inventory'
  | 'ota-pricing'
  | 'property-media'
  | 'crm-chat'
  | 'hr-governance'
  | 'analytics-reports';

export type RiskLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface PmsRouteItem {
  id: string;
  path: string;
  module: ModuleId;
  risk: RiskLevel;
  enabled: boolean;
}

export const PMS_CRAWLER_CONFIG = {
  baseUrl: 'https://pms.hotel7days.com',
  cdpEndpoint: 'http://127.0.0.1:9222',
  outputDir: 'cdp-artifacts',
  throttleDelayMs: 1800,
  hydrationTimeoutMs: 3500,
  captureScreenshots: true,
  // Whitelist cho cac endpoint POST chi dung de doc du lieu (neu backend co GraphQL hoac /search)
  allowedReadOnlyPostPatterns: ['/graphql', '/query', '/search', '/filter'] as string[],
};

export const PMS_ROUTES: PmsRouteItem[] = [
  // 1. Front Desk & Real-time Operations (9)
  { id: 'timeline', path: '/timeline', module: 'front-desk', risk: 'CRITICAL', enabled: true },
  { id: 'room-map', path: '/room-map', module: 'front-desk', risk: 'CRITICAL', enabled: true },
  { id: 'front-office', path: '/front-office', module: 'front-desk', risk: 'CRITICAL', enabled: true },
  { id: 'admin-bookings', path: '/admin/bookings', module: 'front-desk', risk: 'CRITICAL', enabled: true },
  { id: 'bca', path: '/bca', module: 'front-desk', risk: 'CRITICAL', enabled: true },
  { id: 'handovers', path: '/handovers', module: 'front-desk', risk: 'CRITICAL', enabled: true },
  { id: 'reception-tools', path: '/reception-tools', module: 'front-desk', risk: 'HIGH', enabled: true },
  { id: 'loans', path: '/loans', module: 'front-desk', risk: 'HIGH', enabled: true },
  { id: 'meeting-rooms', path: '/meeting-rooms', module: 'front-desk', risk: 'HIGH', enabled: true },

  // 2. Housekeeping & Ancillary Operations (6)
  { id: 'inspections', path: '/inspections', module: 'housekeeping-ops', risk: 'MEDIUM', enabled: true },
  { id: 'housekeeping-tasks', path: '/housekeeping-tasks', module: 'housekeeping-ops', risk: 'MEDIUM', enabled: true },
  { id: 'orders', path: '/orders', module: 'housekeeping-ops', risk: 'HIGH', enabled: true },
  { id: 'vending-machines', path: '/vending-machines', module: 'housekeeping-ops', risk: 'HIGH', enabled: true },
  { id: 'admin-service-categories', path: '/admin/service-categories', module: 'housekeeping-ops', risk: 'MEDIUM', enabled: true },
  { id: 'admin-services', path: '/admin/services', module: 'housekeeping-ops', risk: 'MEDIUM', enabled: true },

  // 3. Finance, Billing & Inventory (4)
  { id: 'invoices', path: '/invoices', module: 'finance-inventory', risk: 'CRITICAL', enabled: true },
  { id: 'finance', path: '/finance', module: 'finance-inventory', risk: 'CRITICAL', enabled: true },
  { id: 'inventory', path: '/inventory', module: 'finance-inventory', risk: 'HIGH', enabled: true },
  { id: 'admin-payment-methods', path: '/admin/payment-methods', module: 'finance-inventory', risk: 'CRITICAL', enabled: true },

  // 4. OTA Channel Manager & Pricing (5)
  { id: 'admin-channel-manager', path: '/admin/channel-manager', module: 'ota-pricing', risk: 'CRITICAL', enabled: true },
  { id: 'admin-ota-agoda', path: '/admin/ota-agoda', module: 'ota-pricing', risk: 'CRITICAL', enabled: true },
  { id: 'admin-airbnb-pricing', path: '/admin/airbnb-pricing', module: 'ota-pricing', risk: 'CRITICAL', enabled: true },
  { id: 'admin-rate-plans', path: '/admin/rate-plans', module: 'ota-pricing', risk: 'CRITICAL', enabled: true },
  { id: 'admin-booking-sources', path: '/admin/booking-sources', module: 'ota-pricing', risk: 'HIGH', enabled: true },

  // 5. Property Setup & Media Suite (7)
  { id: 'admin-media', path: '/admin/media', module: 'property-media', risk: 'HIGH', enabled: true },
  { id: 'admin-properties', path: '/admin/properties', module: 'property-media', risk: 'CRITICAL', enabled: true },
  { id: 'admin-tenants', path: '/admin/tenants', module: 'property-media', risk: 'CRITICAL', enabled: true },
  { id: 'admin-room-types', path: '/admin/room-types', module: 'property-media', risk: 'HIGH', enabled: true },
  { id: 'admin-floors', path: '/admin/floors', module: 'property-media', risk: 'MEDIUM', enabled: true },
  { id: 'admin-rooms', path: '/admin/rooms', module: 'property-media', risk: 'HIGH', enabled: true },
  { id: 'admin-room-amenities', path: '/admin/room-amenities', module: 'property-media', risk: 'MEDIUM', enabled: true },

  // 6. Customer Chat & Chatbot CMS (2)
  { id: 'admin-chat', path: '/admin/chat', module: 'crm-chat', risk: 'HIGH', enabled: true },
  { id: 'chatbot-cms', path: '/chatbot-cms', module: 'crm-chat', risk: 'MEDIUM', enabled: true },

  // 7. HR, KPI, SOP & RBAC Governance (6)
  { id: 'hr', path: '/hr', module: 'hr-governance', risk: 'HIGH', enabled: true },
  { id: 'kpi', path: '/kpi', module: 'hr-governance', risk: 'MEDIUM', enabled: true },
  { id: 'sop', path: '/sop', module: 'hr-governance', risk: 'LOW', enabled: true },
  { id: 'admin-employees', path: '/admin/employees', module: 'hr-governance', risk: 'HIGH', enabled: true },
  { id: 'admin-departments', path: '/admin/departments', module: 'hr-governance', risk: 'MEDIUM', enabled: true },
  { id: 'admin-roles', path: '/admin/roles', module: 'hr-governance', risk: 'CRITICAL', enabled: true },

  // 8. Executive Reports & Analytics (4)
  { id: 'admin-reports', path: '/admin/reports', module: 'analytics-reports', risk: 'LOW', enabled: true },
  { id: 'admin-reports-daily', path: '/admin/reports/daily', module: 'analytics-reports', risk: 'LOW', enabled: true },
  { id: 'admin-reports-monthly', path: '/admin/reports/monthly', module: 'analytics-reports', risk: 'LOW', enabled: true },
  { id: 'admin-reports-bookings', path: '/admin/reports/bookings', module: 'analytics-reports', risk: 'LOW', enabled: true },
];
