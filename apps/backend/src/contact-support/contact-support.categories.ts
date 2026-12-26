/**
 * Canonical Contact Us support request categories.
 * Keep this list in sync with the Contact Us form and Admin Support Inbox.
 * Additive feature: these categories do not modify existing chat/complaints flows.
 */
export interface ContactSupportCategory {
  value: string;
  label: string;
  subcategories: string[];
}

export const CONTACT_SUPPORT_CATEGORIES: ContactSupportCategory[] = [
  { value: 'account-profile', label: 'Account & Profile', subcategories: ['Account registration', 'Account settings', 'Profile management', 'Username & Femo ID', 'Femo Mail', 'Account recovery', 'Account deactivation or deletion'] },
  { value: 'security-privacy', label: 'Security & Privacy', subcategories: ['Account security', 'Suspicious activity', 'Hacked account', 'Privacy settings', 'Data protection', 'Block & restrict', 'Two-factor authentication'] },
  { value: 'verification-certification', label: 'Verification & Certification', subcategories: ['Email verification', 'Phone verification', 'Identity verification (KYC)', 'Creator certification', 'Business verification', 'Verification badge issues'] },
  { value: 'vip-payments', label: 'VIP & Payments', subcategories: ['VIP membership', 'VIP subscription', 'VIP payment issues', 'Refund requests', 'Payment history', 'Billing issues'] },
  { value: 'business-advertising', label: 'Business & Advertising', subcategories: ['Business account', 'Business profile', 'Business promotion', 'Advertising campaigns', 'Ad account issues', 'Ad payments & billing', 'Ad approval or rejection', 'Ad performance', 'Brand partnerships', 'Sponsorships', 'Business analytics'] },
  { value: 'ai-tools', label: 'AI & Tools', subcategories: ['AI assistant', 'AI content generation', 'AI image tools', 'AI video tools', 'AI writing tools', 'AI recommendations', 'AI features & access', 'AI errors & bugs', 'Other Femo tools'] },
  { value: 'marketplace-buyer', label: 'Marketplace – Buyer', subcategories: ['Product search', 'Order issues', 'Payment issues', 'Delivery & shipping', 'Returns & refunds', 'Buyer protection', 'Seller communication', 'Buyer disputes'] },
  { value: 'marketplace-seller', label: 'Marketplace – Seller', subcategories: ['Seller registration', 'Seller verification', 'Store management', 'Product listing', 'Inventory management', 'Order management', 'Seller payments & payouts', 'Shipping & delivery', 'Seller performance', 'Seller disputes'] },
  { value: 'creator-content', label: 'Creator & Content', subcategories: ['Creator account', 'Creator monetization', 'Posts & articles', 'Photos & albums', 'Videos', 'Reels', 'Live streaming', 'Content upload issues', 'Content copyright', 'Content reach & engagement'] },
  { value: 'social-features', label: 'Social Features', subcategories: ['Friends & followers', 'Messages & chat', 'Voice & video calls', 'Notifications', 'Comments & reactions', 'Pages', 'Groups', 'Channels', 'Community issues'] },
  { value: 'reports-complaints', label: 'Reports & Complaints', subcategories: ['Report a user', 'Report a post', 'Report a page, group or channel', 'Harassment & abuse', 'Fake accounts', 'Scam & fraud', 'Copyright complaints', 'Other safety concerns'] },
  { value: 'technical-support', label: 'Technical Support', subcategories: ['Website issues', 'Mobile compatibility', 'Login errors', 'Loading & performance', 'Upload errors', 'App bugs', 'Feature not working', 'Other technical issues'] },
  { value: 'staff-platform-services', label: 'Staff & Platform Services', subcategories: ['Staff support', 'Partnership requests', 'Developer / API support', 'Integration support', 'Platform policies', 'Suggestions & feature requests'] },
  { value: 'other', label: 'Other', subcategories: ['General inquiry', 'Feedback', 'Other support request'] },
];

export const CONTACT_SUPPORT_MAX_WORDS = 1500;

export function isValidContactSupportCategory(category: string, subcategory?: string): boolean {
  const match = CONTACT_SUPPORT_CATEGORIES.find((item) => item.value === category);
  return Boolean(match && (!subcategory || match.subcategories.includes(subcategory)));
}

export function countContactSupportWords(message: string): number {
  const trimmed = message.trim();
  return trimmed ? trimmed.split(/\\s+/u).length : 0;
}
