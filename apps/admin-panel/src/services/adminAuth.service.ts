import { API_BASE_URL } from '../config';

export const AdminRole = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  MANAGER: 'MANAGER',
  MANAGER_1: 'MANAGER_1',
  MANAGER_2: 'MANAGER_2',
  CEO: 'CEO',
  A_PLUS_ACCOUNTANT: 'A_PLUS_ACCOUNTANT',
  ADMIN: 'ADMIN',
  SUPPORT_AGENT: 'SUPPORT_AGENT',
  COMPLAINT_SPECIALIST: 'COMPLAINT_SPECIALIST',
  GENERAL_STAFF: 'GENERAL_STAFF',
} as const;

export type AdminRoleType = typeof AdminRole[keyof typeof AdminRole];
export interface AdminUser {
  id: string; firstName: string; lastName: string; serviceNumber: string;
  role: AdminRoleType; email?: string; department?: string; jobTitle?: string; notes?: string; language?: string;
}

const TOKEN_KEY = 'femospace_admin_access_token';
const SESSION_KEY = 'admin_session';

class AdminAuthService {
  private currentUser: AdminUser | null = null;

  constructor() {
    try {
      const saved = localStorage.getItem(SESSION_KEY);
      if (saved) this.currentUser = JSON.parse(saved) as AdminUser;
    } catch {
      localStorage.removeItem(SESSION_KEY);
      this.currentUser = null;
    }
  }

  async login(firstName: string, lastName: string, serviceNumber: string, secretKey: string): Promise<AdminUser | null> {
    const response = await fetch(`${API_BASE_URL}/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: firstName.trim(), lastName: lastName.trim(), serviceNumber: serviceNumber.trim(), secretKey }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.access_token || !result.user) {
      throw new Error(result.message || 'Admin authentication failed');
    }
    const user: AdminUser = {
      id: String(result.user.id),
      firstName: result.user.firstName || firstName.trim(),
      lastName: result.user.lastName || lastName.trim(),
      serviceNumber: serviceNumber.trim(),
      role: result.user.role as AdminRoleType,
      department: result.user.department || '',
      jobTitle: result.user.jobTitle || '',
    };
    localStorage.setItem(TOKEN_KEY, result.access_token);
    localStorage.setItem(SESSION_KEY, JSON.stringify(user));
    this.currentUser = user;
    return user;
  }

  getToken(): string | null {
    return localStorage.getItem(TOKEN_KEY);
  }

  logout() {
    this.currentUser = null;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(SESSION_KEY);
  }


  async getEmployees(): Promise<AdminUser[]> {
    const token = this.getToken();
    if (!token) throw new Error('Admin session expired. Please sign in again.');
    const response = await fetch(`${API_BASE_URL}/admin/personnel`, { headers: { Authorization: `Bearer ${token}` } });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(result.items)) throw new Error(result.message || 'Could not load personnel records.');
    return result.items.map((item: any) => ({
      id: String(item._id || item.id), firstName: item.firstName || '', lastName: item.lastName || '',
      serviceNumber: item.serviceNumber || '', role: item.role as AdminRoleType, email: item.email || '',
      department: item.department || '', jobTitle: item.jobTitle || '', notes: item.notes || '',
    }));
  }

  async registerEmployee(data: { firstName: string; lastName: string; email: string; role: AdminRoleType; department?: string; notes?: string }): Promise<{ employee: AdminUser; generatedCredentials: { serviceNumber: string; secretKey: string } }> {
    const token = this.getToken();
    if (!token) throw new Error('Admin session expired. Please sign in again.');
    const response = await fetch(`${API_BASE_URL}/admin/personnel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.generatedCredentials) throw new Error(result.message || 'Could not register personnel.');
    const employee: AdminUser = {
      id: String(result._id || result.id), firstName: result.firstName || data.firstName,
      lastName: result.lastName || data.lastName, serviceNumber: result.serviceNumber || result.generatedCredentials.serviceNumber,
      role: (result.role || data.role) as AdminRoleType, email: result.email || data.email,
      department: result.department || data.department || '', jobTitle: result.jobTitle || '', notes: result.notes || data.notes || '',
    };
    return { employee, generatedCredentials: result.generatedCredentials };
  }

  async updateUserLanguagePreference(languageCode: string): Promise<void> {
    localStorage.setItem('femospace_admin_language', languageCode);
  }

  getCurrentUser(): AdminUser | null {
    const token = this.getToken();
    if (!token) return null;
    return this.currentUser;
  }
}

export const adminAuthService = new AdminAuthService();
