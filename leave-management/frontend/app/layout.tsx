import type { Metadata } from 'next';
import './globals.css';
import "../design-system/suite.css";
import { AuthProvider } from '@/context/AuthContext';
import { ThemeProvider } from '@/components/theme-provider';
import { themeInitScript } from '@/lib/theme-sync';
import OpenPage from '@/components/OpenPage';
import AttendancePresenceReporter from '@/components/AttendancePresenceReporter';


export const metadata: Metadata = {
  title: 'Leave Management',
  description: 'Manage employee leave requests and approvals',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Theme sync script - reads from shared cookie before hydration */}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <AuthProvider>
          <OpenPage />
          <AttendancePresenceReporter />
          <ThemeProvider
            attribute="class"
            defaultTheme="system"
            storageKey="seemplify_theme"
            enableSystem
            disableTransitionOnChange
          >
            {children}
          </ThemeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
