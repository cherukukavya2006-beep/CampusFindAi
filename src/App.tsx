import React, { useState, useEffect } from 'react';
import { 
  Sparkles, 
  ShieldCheck, 
  Search, 
  Key, 
  CheckCircle2, 
  HelpCircle, 
  BarChart3, 
  Shield, 
  ArrowRight,
  Menu,
  X,
  Compass,
  PackageCheck,
  User,
  Lock,
  Mail,
  UserCheck
} from 'lucide-react';
import { LostItemForm } from './components/LostItemForm.tsx';
import { FoundItemForm } from './components/FoundItemForm.tsx';
import { MatchComparisonView } from './components/MatchComparisonView.tsx';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { UnclaimedItemsView } from './components/UnclaimedItemsView.tsx';
import { DashboardStats } from './components/DashboardStats.tsx';
import { DemoGuideView } from './components/DemoGuideView.tsx';
import { SecurityGuideView } from './components/SecurityGuideView.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { useAuth } from './context/AuthContext.tsx';
import { seedDemoDataIfNeeded } from './services/seedService.ts';
import { LostItem, FoundItem, PossibleMatch } from './types.ts';

type ActiveView = 
  | 'home' 
  | 'lost' 
  | 'found' 
  | 'match_view' 
  | 'admin' 
  | 'unclaimed' 
  | 'dashboard' 
  | 'demo'
  | 'security';

export default function App() {
  const { currentUser, openAuthModal } = useAuth();

  const isReportFoundPath = () => {
    if (typeof window === 'undefined') return false;
    const clean = window.location.pathname.replace(/\/+$/, '');
    return clean === '/report-found';
  };

  const [currentView, setCurrentView] = useState<ActiveView>(() => {
    return isReportFoundPath() ? 'found' : 'home';
  });
  const [selectedMatch, setSelectedMatch] = useState<{
    match: PossibleMatch;
    lost: LostItem;
    found: FoundItem;
  } | null>(null);
  const [isFromQrScan, setIsFromQrScan] = useState(() => isReportFoundPath());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Initialize sample data if collection is empty
  useEffect(() => {
    seedDemoDataIfNeeded();

    const handlePopState = () => {
      if (isReportFoundPath()) {
        setCurrentView('found');
        setIsFromQrScan(true);
      } else {
        setCurrentView('home');
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleOpenMatch = (match: PossibleMatch, lost: LostItem, found: FoundItem) => {
    setSelectedMatch({ match, lost, found });
    setCurrentView('match_view');
  };

  const navigateTo = (view: ActiveView) => {
    setCurrentView(view);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (typeof window !== 'undefined') {
      if (view === 'found') {
        window.history.pushState(null, '', '/report-found');
      } else if (view === 'home') {
        window.history.pushState(null, '', '/');
      }
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col font-sans selection:bg-purple-100 selection:text-purple-900">
      {/* GLOBAL NAVBAR */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          {/* Brand Logo */}
          <button
            onClick={() => navigateTo('home')}
            className="flex items-center gap-2 group text-left cursor-pointer shrink-0"
          >
            <div className="w-8 h-8 rounded-lg bg-indigo-950 flex items-center justify-center text-white font-black text-sm shadow-xs group-hover:scale-105 transition-transform">
              CF
            </div>
            <div>
              <span className="font-extrabold text-base tracking-tight text-slate-900 block leading-tight">
                CampusFind <span className="text-purple-600">AI</span>
              </span>
              <span className="text-[10px] text-slate-600 font-medium tracking-wide">
                Campus Lost & Found
              </span>
            </div>
          </button>

          {/* Secondary Links Desktop */}
          <nav className="hidden lg:flex items-center gap-1 text-xs font-medium text-slate-600">
            <button
              onClick={() => navigateTo('dashboard')}
              className={`px-2.5 py-1.5 rounded-lg transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer ${
                currentView === 'dashboard' ? 'bg-slate-100 text-slate-900 font-semibold' : ''
              }`}
            >
              Dashboard
            </button>
            <button
              onClick={() => navigateTo('unclaimed')}
              className={`px-2.5 py-1.5 rounded-lg transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer ${
                currentView === 'unclaimed' ? 'bg-slate-100 text-slate-900 font-semibold' : ''
              }`}
            >
              Unclaimed Items
            </button>
            <button
              onClick={() => navigateTo('demo')}
              className={`px-2.5 py-1.5 rounded-lg transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer ${
                currentView === 'demo' ? 'bg-purple-100 text-purple-900 font-semibold' : ''
              }`}
            >
              Demo Guide
            </button>
            <button
              onClick={() => navigateTo('security')}
              className={`px-2.5 py-1.5 rounded-lg transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer ${
                currentView === 'security' ? 'bg-purple-100 text-purple-900 font-semibold' : ''
              }`}
            >
              Security Guide
            </button>
            <button
              onClick={() => navigateTo('admin')}
              className={`px-2.5 py-1.5 rounded-lg transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer ${
                currentView === 'admin' ? 'bg-purple-100 text-purple-900 font-semibold' : ''
              }`}
            >
              Admin Portal
            </button>
          </nav>

          {/* Active User Account Status & Switcher */}
          <div className="flex items-center gap-2">
            <button
              onClick={openAuthModal}
              className="flex items-center gap-2 p-1.5 sm:px-3 sm:py-1.5 rounded-xl border border-slate-200 hover:border-purple-300 hover:bg-purple-50/50 transition-all text-left cursor-pointer"
              title="Click to view or switch account"
            >
              <div className="w-7 h-7 rounded-lg bg-indigo-950 text-purple-200 flex items-center justify-center font-bold text-xs shrink-0">
                {currentUser?.name ? currentUser.name.charAt(0) : 'U'}
              </div>
              <div className="hidden sm:block text-left">
                <span className="text-[11px] font-bold text-slate-900 block leading-tight truncate max-w-[120px]">
                  {currentUser?.name || 'Sign In'}
                </span>
                <span className="text-[10px] text-purple-700 font-mono block leading-tight truncate max-w-[130px]">
                  {currentUser?.email || 'Set account'}
                </span>
              </div>
            </button>

            {/* Mobile menu toggle */}
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label="Toggle menu"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile menu dropdown */}
        {mobileMenuOpen && (
          <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-3 space-y-1 text-sm font-medium animate-fade-in shadow-lg">
            <button
              onClick={() => navigateTo('home')}
              className="w-full text-left py-2 px-3 rounded-lg hover:bg-slate-50 text-slate-700"
            >
              Home
            </button>
            <button
              onClick={() => navigateTo('dashboard')}
              className="w-full text-left py-2 px-3 rounded-lg hover:bg-slate-50 text-slate-700"
            >
              Dashboard
            </button>
            <button
              onClick={() => navigateTo('unclaimed')}
              className="w-full text-left py-2 px-3 rounded-lg hover:bg-slate-50 text-slate-700"
            >
              Unclaimed Items
            </button>
            <button
              onClick={() => navigateTo('demo')}
              className="w-full text-left py-2 px-3 rounded-lg hover:bg-slate-50 text-slate-700"
            >
              Demo Guide
            </button>
            <button
              onClick={() => navigateTo('security')}
              className="w-full text-left py-2 px-3 rounded-lg hover:bg-slate-50 text-slate-700"
            >
              Security Guide
            </button>
            <button
              onClick={() => navigateTo('admin')}
              className="w-full text-left py-2 px-3 rounded-lg hover:bg-slate-50 text-slate-700 font-semibold"
            >
              Security / Admin Portal
            </button>
          </div>
        )}
      </header>

      {/* Global Auth Modal for Login, Register, or 1-Click Fast Switch */}
      <AuthModal />

      {/* MAIN VIEW CONTAINER */}
      <main className="flex-1 flex flex-col justify-center">
        {/* ========================================================================= */}
        {/* 1. HOMEPAGE */}
        {/* ========================================================================= */}
        {currentView === 'home' && (
          <div className="w-full max-w-lg mx-auto px-4 py-8 sm:py-12 flex flex-col items-center justify-center text-center animate-fade-in">
            {/* BRANDING */}
            <h1 className="text-3xl sm:text-4xl font-extrabold text-slate-900 tracking-tight">
              CampusFind AI
            </h1>

            {/* TAGLINE */}
            <p className="text-base sm:text-lg font-semibold text-purple-700 mt-1">
              Find It. Match It. Return It.
            </p>

            {/* CURRENT LOGGED-IN TEST PROFILE BANNER */}
            <div className="mt-5 mb-2 w-full p-3 bg-white rounded-2xl border border-slate-200 shadow-2xs flex items-center justify-between text-left">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-purple-100 text-purple-700 flex items-center justify-center font-bold text-xs shrink-0">
                  <UserCheck className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-bold text-slate-900">
                    Logged in as: <span className="text-purple-700">{currentUser?.name}</span>
                  </p>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {currentUser?.email}
                  </p>
                </div>
              </div>
              <button
                onClick={openAuthModal}
                className="px-3 py-1 bg-slate-100 hover:bg-purple-100 hover:text-purple-900 text-slate-700 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0"
              >
                Switch User
              </button>
            </div>

            {/* QUESTION */}
            <p className="text-lg sm:text-xl font-bold text-slate-800 mt-6 mb-5">
              Lost or found something on campus?
            </p>

            {/* TWO LARGE PRIMARY ACTIONS */}
            <div className="w-full space-y-3.5 mb-10">
              {/* ACTION 1: I LOST SOMETHING */}
              <button
                onClick={() => navigateTo('lost')}
                className="w-full py-4 px-6 rounded-2xl bg-indigo-950 hover:bg-indigo-900 active:bg-slate-950 text-white font-bold text-lg transition-all shadow-md hover:shadow-lg active:scale-[0.99] cursor-pointer"
              >
                I LOST SOMETHING
              </button>

              {/* ACTION 2: I FOUND SOMETHING */}
              <button
                onClick={() => {
                  setIsFromQrScan(false);
                  navigateTo('found');
                }}
                className="w-full py-4 px-6 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-lg transition-all shadow-md hover:shadow-lg active:scale-[0.99] flex flex-col items-center justify-center cursor-pointer"
              >
                <span>I FOUND SOMETHING</span>
                <span className="text-xs font-normal text-emerald-100 opacity-90 mt-0.5">
                  Upload photo & report discovery
                </span>
              </button>
            </div>

            {/* THREE-STEP EXPLANATION AT BOTTOM */}
            <div className="pt-4 border-t border-slate-200/80 w-full text-center space-y-1 text-sm font-semibold text-slate-600">
              <p className="text-slate-800">AI finds the match.</p>
              <p className="text-slate-800">Owner receives automatic email notification.</p>
              <p className="text-emerald-700 font-bold">Items safely verified and returned.</p>
            </div>
          </div>
        )}

        {/* 2. LOST ITEM FLOW */}
        {currentView === 'lost' && (
          <LostItemForm
            onBack={() => navigateTo('home')}
            onViewMatch={(m, l, f) => handleOpenMatch(m, l, f)}
            onReportSuccess={() => {}}
          />
        )}

        {/* 3. FOUND ITEM FLOW */}
        {currentView === 'found' && (
          <FoundItemForm
            onBack={() => navigateTo('home')}
            onSuccessReturnHome={() => navigateTo('home')}
            onViewMatch={(m, l, f) => handleOpenMatch(m, l, f)}
            isFromQrScan={isFromQrScan}
          />
        )}

        {/* 4. MATCH COMPARISON VIEW & CLAIM */}
        {currentView === 'match_view' && selectedMatch && (
          <MatchComparisonView
            match={selectedMatch.match}
            lostItem={selectedMatch.lost}
            foundItem={selectedMatch.found}
            onBack={() => navigateTo('home')}
            onClaimSubmitted={() => {
              alert('Claim submitted! Campus Security will verify your private details before issuing a pickup OTP.');
              navigateTo('home');
            }}
          />
        )}

        {/* 5. SECURITY / ADMIN PORTAL */}
        {currentView === 'admin' && (
          <AdminDashboard onBack={() => navigateTo('home')} />
        )}

        {/* 6. UNCLAIMED ITEMS */}
        {currentView === 'unclaimed' && (
          <UnclaimedItemsView
            onBack={() => navigateTo('home')}
            onSelectReportLost={() => navigateTo('lost')}
          />
        )}

        {/* 7. DASHBOARD */}
        {currentView === 'dashboard' && (
          <DashboardStats
            onBack={() => navigateTo('home')}
            onOpenMatch={(m, l, f) => handleOpenMatch(m, l, f)}
          />
        )}

        {/* 8. DEMO GUIDE */}
        {currentView === 'demo' && (
          <DemoGuideView
            onBack={() => navigateTo('home')}
            onOpenReportLost={() => navigateTo('lost')}
            onOpenReportFound={() => navigateTo('found')}
            onOpenAdmin={() => navigateTo('admin')}
          />
        )}

        {/* 9. SECURITY GUIDE */}
        {currentView === 'security' && (
          <SecurityGuideView onBack={() => navigateTo('home')} />
        )}
      </main>

      {/* FOOTER */}
      <footer className="bg-white border-t border-slate-200 py-4 px-4 text-center text-xs text-slate-600">
        <p>
          CampusFind AI • College Campus Lost & Found System
        </p>
      </footer>
    </div>
  );
}
