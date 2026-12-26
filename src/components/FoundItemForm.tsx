import React, { useState, useRef, useEffect } from 'react';
import { 
  ArrowLeft, 
  Upload, 
  Sparkles, 
  CheckCircle, 
  MapPin, 
  Calendar, 
  Clock, 
  ShieldCheck, 
  Tag,
  Search,
  Zap,
  Check,
  FolderOpen,
  RotateCcw,
  Camera,
  Mail,
  MailCheck,
  AlertCircle,
  UserCheck
} from 'lucide-react';
import { createFoundItem, fetchLostItems, createMatch, fetchMatches, markMatchEmailSent, MATCH_CREATION_THRESHOLD } from '../services/dbService.ts';
import { analyzeItemImageWithStatus, calculateAIMatch, MATCH_NOTIFICATION_THRESHOLD } from '../services/aiService.ts';
import { sendFoundReportConfirmationEmail, sendMatchNotificationEmail, EmailNotificationResponse } from '../services/emailService.ts';
import { maskEmail, maskName } from '../services/privacyService.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { FoundItem, LostItem, PossibleMatch } from '../types.ts';
import confetti from 'canvas-confetti';

interface FoundItemFormProps {
  onBack: () => void;
  onSuccessReturnHome?: () => void;
  onViewMatch?: (match: PossibleMatch, lost: LostItem, found: FoundItem) => void;
  isFromQrScan?: boolean;
}

export const FoundItemForm: React.FC<FoundItemFormProps> = ({
  onBack,
  onSuccessReturnHome,
  onViewMatch,
  isFromQrScan = false,
}) => {
  const { currentUser, openAuthModal } = useAuth();

  // Finder identity (sourced from active session or defaults to honest campus citizen)
  const [finderName, setFinderName] = useState(currentUser?.name || 'Campus Finder');
  const [finderEmail, setFinderEmail] = useState(currentUser?.email || '');
  const [userId, setUserId] = useState(currentUser?.id || 'user_finder');

  useEffect(() => {
    if (currentUser) {
      setFinderName(currentUser.name);
      setFinderEmail(currentUser.email);
      setUserId(currentUser.id);
    }
  }, [currentUser]);

  // Clean form fields without hardcoded fixtures - Category defaults to empty
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [color, setColor] = useState('');
  const [location, setLocation] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [time, setTime] = useState('11:00 AM');
  const [description, setDescription] = useState('');
  const [secretDetail, setSecretDetail] = useState('');
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [detectionMessage, setDetectionMessage] = useState<string | null>(null);
  const [detectionIsFallback, setDetectionIsFallback] = useState(false);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittedItem, setSubmittedItem] = useState<FoundItem | null>(null);
  const [discoveredMatch, setDiscoveredMatch] = useState<{
    match: PossibleMatch;
    lost: LostItem;
    meetsThreshold?: boolean;
  } | null>(null);
  const [emailNotification, setEmailNotification] = useState<EmailNotificationResponse | null>(null);
  const [confirmationEmailSent, setConfirmationEmailSent] = useState<boolean>(false);
  const [emailSendFailed, setEmailSendFailed] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Quick fill helper for testing matching flow
  const handleFillSample = () => {
    setTitle('Vivo mobile charger');
    setCategory('Charger');
    setBrand('Vivo');
    setModel('FlashCharge adapter');
    setColor('White');
    setLocation('College Canteen');
    setDate(new Date().toISOString().split('T')[0]);
    setTime('12:45 PM');
    setDescription('Found white Vivo phone charger with fast charge cable near canteen lunch seating.');
    setSecretDetail('Type-C cable has tiny blue tape around the neck and serial ending in 44W');
  };

  const processFile = (file: File) => {
    if (!file || !file.type.startsWith('image/')) return;

    const reader = new FileReader();
    reader.onload = async () => {
      const base64 = reader.result as string;
      setImagePreview(base64);
      setDetectionMessage(null);
      setDetectionIsFallback(false);

      // Trigger Gemini AI image analysis to auto-extract details
      setIsAnalyzing(true);
      const { analysis, message } = await analyzeItemImageWithStatus(base64);
      setIsAnalyzing(false);

      if (analysis && (analysis.name || analysis.category || analysis.brand || analysis.description || analysis.generalAppearance)) {
        if (analysis.name && !title) setTitle(analysis.name);
        if (analysis.category) setCategory(analysis.category);
        if (analysis.brand && !brand) setBrand(analysis.brand);
        if (analysis.model && !model) setModel(analysis.model);
        if (analysis.color && !color) setColor(analysis.color);
        const descText = analysis.description || analysis.generalAppearance;
        if (descText && !description && !descText.includes('Image received')) {
          setDescription(descText);
        }
        setDetectionIsFallback(false);
        setDetectionMessage(message || 'Details auto-filled from your photo. You can review and edit below.');
      } else {
        setDetectionIsFallback(true);
        setDetectionMessage(message || "Couldn't detect details, please fill in manually.");
      }
    };
    reader.readAsDataURL(file);
  };

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      processFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      processFile(file);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !location.trim()) {
      alert('Please provide an item name and the location where you found it.');
      return;
    }

    const currentFinderEmail = (finderEmail || currentUser?.email || '').trim();
    if (!currentFinderEmail || !currentFinderEmail.includes('@')) {
      alert('Please provide a valid college or personal email address so we can send your turn-in receipt.');
      openAuthModal();
      return;
    }

    setIsSubmitting(true);
    setEmailSendFailed(false);
    setConfirmationEmailSent(false);

    try {
      // 1. Save Found Item in Firestore in foundItems collection with status = "UNCLAIMED"
      const created = await createFoundItem({
        userId: currentUser?.id || userId,
        finderName: currentUser?.name || finderName || 'Campus Citizen',
        finderEmail: currentFinderEmail,
        title,
        itemName: title,
        category,
        brand,
        model,
        color,
        location,
        foundLocation: location,
        date,
        foundDate: date,
        time,
        foundTime: time,
        description,
        secretDetail: secretDetail.trim() || undefined,
        privateSecretDetail: secretDetail.trim() || undefined,
        imageUrl: imagePreview || undefined,
        image: imagePreview || undefined,
        status: 'UNCLAIMED',
        storageLocation: 'Campus Security Custody Desk',
        custodyBy: currentUser?.name || 'Campus Citizen',
      });

      // 1b. Immediately dispatch confirmation receipt email to the finder
      try {
        const confirmResult = await sendFoundReportConfirmationEmail({
          to: currentFinderEmail,
          finderName: currentUser?.name || finderName || 'Campus Citizen',
          title: created.title,
          category: created.category,
          location: created.location,
          date: created.date,
          time: created.time,
          storageLocation: created.storageLocation,
        });
        if (confirmResult.sent) {
          setConfirmationEmailSent(true);
        } else {
          setEmailSendFailed(true);
        }
      } catch (confirmErr) {
        console.error('Error sending found report confirmation email:', confirmErr);
        setEmailSendFailed(true);
      }

      // 2. Run existing AI matching process against the LOST ITEMS database
      const lostItems = await fetchLostItems();
      const existingMatches = await fetchMatches();

      let bestMatch: { match: PossibleMatch; lost: LostItem; meetsThreshold: boolean } | null = null;
      let primaryEmailResult: EmailNotificationResponse | null = null;

      for (const l of lostItems) {
        if (l.status === 'RETURNED' || l.status === 'CLAIMED') continue;

        // Perform AI matching comparison (weighted: image 35%, text 30%, attributes 15%, location 10%, time 10%)
        const comparison = await calculateAIMatch(l, created);

        // Requirement 1: Only create a match if confidence is at least 70%
        if (comparison.confidenceScore >= MATCH_CREATION_THRESHOLD) {
          // Check for existing match record to avoid duplicates
          const existing = existingMatches.find(
            (m) => m.lostItemId === l.id && m.foundItemId === created.id
          );

          const matchRecord = existing || (await createMatch({
            lostItemId: l.id,
            foundItemId: created.id,
            ownerEmail: l.ownerEmail || '',
            matchScore: comparison.confidenceScore,
            confidenceScore: comparison.confidenceScore,
            breakdown: comparison.breakdown,
            matchedFields: comparison.reasons,
            reasons: comparison.reasons,
            aiNotes: comparison.aiNotes,
            status: 'PENDING_REVIEW',
          }));

          if (matchRecord) {
            // Requirement 1c: Send "possible match found" email to lost-item owner whenever match of 70% or higher is created
            const meetsThreshold = comparison.confidenceScore >= 70;

            // Notify owner if confidence >= 70% and email not already sent
            if (meetsThreshold && !matchRecord.emailSent) {
              const targetRecipient = (l.ownerEmail || '').trim();

              if (targetRecipient && targetRecipient.includes('@')) {
                try {
                  const emailRes = await sendMatchNotificationEmail({
                    to: targetRecipient,
                    lostItem: l,
                    foundItem: created,
                    confidenceScore: comparison.confidenceScore,
                  });

                  if (emailRes && emailRes.sent) {
                    await markMatchEmailSent(matchRecord.id, targetRecipient);
                    matchRecord.emailSent = true;
                    matchRecord.emailSentTo = targetRecipient;
                    if (!primaryEmailResult) {
                      primaryEmailResult = emailRes;
                    }
                  } else {
                    setEmailSendFailed(true);
                  }
                } catch (emailErr) {
                  console.error(`[CampusFind AI] Failed sending match notification to owner ${targetRecipient}:`, emailErr);
                  setEmailSendFailed(true);
                }
              }
            }

            if (!bestMatch || comparison.confidenceScore > bestMatch.match.confidenceScore) {
              bestMatch = { match: matchRecord, lost: l, meetsThreshold };
            }
          }
        }
      }

      setSubmittedItem(created);
      setDiscoveredMatch(bestMatch);
      setEmailNotification(primaryEmailResult);
      confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
    } catch (err) {
      console.error('Error reporting found item:', err);
    } finally {
      setIsSubmitting(false);
    }
  };

  // SUCCESS CONFIRMATION VIEW
  if (submittedItem) {
    return (
      <div className="max-w-2xl mx-auto py-8 px-4 animate-fade-in">
        <div className="bg-white rounded-2xl p-6 sm:p-8 shadow-sm border border-slate-200 text-center">
          <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto mb-4">
            <CheckCircle className="w-9 h-9" />
          </div>
          <h2 className="text-2xl font-bold text-slate-900 mb-2">Found Item Reported Successfully</h2>
          <p className="text-slate-600 mb-4 text-sm sm:text-base">
            Thank you for being an honest campus citizen! Your report for <span className="font-semibold text-slate-800">{submittedItem.title}</span> is now active in the system.
          </p>

          {/* Email confirmation status */}
          {confirmationEmailSent ? (
            <div className="mb-6 p-3 bg-emerald-50 rounded-xl border border-emerald-200 text-xs text-emerald-900 font-medium flex items-center justify-center gap-2">
              <MailCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Turn-in confirmation receipt emailed to {maskEmail(submittedItem.finderEmail || finderEmail)}.</span>
            </div>
          ) : emailSendFailed ? (
            <div className="mb-6 p-3 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-900 font-medium flex items-center justify-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>Report saved, but email could not be sent.</span>
            </div>
          ) : null}

          {/* AI MATCH DETECTED BANNER */}
          {discoveredMatch && (
            <div className="bg-purple-50 border border-purple-200 rounded-xl p-5 mb-6 text-left space-y-3">
              <div className="flex items-center gap-2 text-purple-700 font-bold">
                <Sparkles className="w-5 h-5 text-purple-600" />
                <span>AI Detected a Possible Match!</span>
                <span className="ml-auto bg-purple-600 text-white text-xs px-2.5 py-1 rounded-full font-semibold">
                  {discoveredMatch.match.confidenceScore}% Match
                </span>
              </div>
              <p className="text-sm text-purple-900">
                A student has reported losing a matching <span className="font-bold text-slate-900">{discoveredMatch.lost.title}</span> near <span className="font-medium text-slate-800">{discoveredMatch.lost.location}</span>.
              </p>
              <p className="text-xs text-purple-950">
                This item corresponds with a Lost Report (<span className="font-mono font-bold text-purple-800">{discoveredMatch.lost.reportId || 'CF-LOST-001'}</span>) filed by <span className="font-bold text-slate-900">{discoveredMatch.lost.ownerName || 'Student Owner'}</span>.
              </p>

              {/* AUTOMATED EMAIL NOTIFICATION DISPATCH STATUS */}
              {discoveredMatch.lost.ownerEmail && emailNotification?.sent && (
                <div className="mt-2 pt-2 border-t border-purple-200/80">
                  <div className="p-2.5 bg-emerald-50 rounded-lg border border-emerald-200 text-xs text-emerald-950 flex items-center gap-2">
                    <MailCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Notification email dispatched to the lost item's registered owner ({maskEmail(discoveredMatch.lost.ownerEmail)}).</span>
                  </div>
                </div>
              )}

              {onViewMatch && (
                <button
                  onClick={() => onViewMatch(discoveredMatch.match, discoveredMatch.lost, submittedItem)}
                  className="w-full bg-purple-700 hover:bg-purple-800 text-white font-medium px-4 py-2 rounded-lg transition-colors flex items-center justify-center gap-2 shadow-xs text-xs cursor-pointer mt-2"
                >
                  <Search className="w-3.5 h-3.5" />
                  View Matched Report
                </button>
              )}
            </div>
          )}

          {/* Action buttons */}
          <div className="space-y-3">
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 text-left text-xs text-slate-600 space-y-1">
              <p className="font-semibold text-slate-800">Next Campus Steps:</p>
              <p>• If you haven't already, please hand the physical item over to the nearest Campus Security Desk.</p>
              <p>• Campus Security will verify ownership using unique markings or passcodes before releasing the item.</p>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 justify-center pt-2">
              <button
                onClick={() => {
                  setSubmittedItem(null);
                  setDiscoveredMatch(null);
                  setEmailNotification(null);
                  setTitle('');
                  setBrand('');
                  setModel('');
                  setColor('');
                  setLocation('');
                  setDescription('');
                  setImagePreview(null);
                }}
                className="px-5 py-2.5 rounded-lg border border-slate-300 font-medium text-slate-700 hover:bg-slate-50 transition-colors text-sm cursor-pointer"
              >
                Report Another Found Item
              </button>
              <button
                onClick={onSuccessReturnHome || onBack}
                className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium transition-colors text-sm cursor-pointer"
              >
                Return to Campus Home
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // FOUND ITEM FORM
  return (
    <div className="max-w-2xl mx-auto py-6 px-4 animate-fade-in">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <button
          onClick={onBack}
          className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition-colors cursor-pointer"
          aria-label="Go back"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="flex-1">
          <div className="flex items-center justify-between">
            <h1 className="text-2xl font-bold text-slate-900">Report Found Item</h1>
            <button
              type="button"
              onClick={handleFillSample}
              className="text-xs text-emerald-700 hover:text-emerald-900 font-semibold underline cursor-pointer"
            >
              Fill Sample Example
            </button>
          </div>
          <p className="text-xs sm:text-sm text-slate-500">
            Submit item details or upload a photo to automatically notify the student owner.
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="bg-white rounded-2xl p-5 sm:p-7 shadow-sm border border-slate-200 space-y-5">
        {/* LOGGED-IN FINDER IDENTITY CARD */}
        <div className="bg-emerald-950 text-white rounded-xl p-4 flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-200 font-bold">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold tracking-widest text-emerald-300 block">
                Reporting As (Finder)
              </span>
              <p className="font-bold text-base text-white">
                {finderName || 'Campus Citizen'}
              </p>
              <p className="text-xs text-emerald-200 font-mono">
                {finderEmail ? maskEmail(finderEmail) : 'Sign in with college email'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openAuthModal}
            className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-emerald-200 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            Switch Account
          </button>
        </div>

        {/* Photo Upload Box */}
        <div>
          <label className="block text-sm font-semibold text-slate-800 mb-1.5">
            Item Photo <span className="text-slate-400 font-normal">(Upload photo for automatic AI matching)</span>
          </label>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleImageChange}
            className="hidden"
            tabIndex={-1}
            aria-label="Upload photo from device"
          />

          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleImageChange}
            className="hidden"
            tabIndex={-1}
            aria-label="Take photo with camera"
          />

          {/* Clickable & Draggable Box to open File Explorer */}
          <div
            onClick={() => fileInputRef.current?.click()}
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`relative border-2 border-dashed rounded-xl p-5 transition-all text-center cursor-pointer select-none group ${
              isDragging
                ? 'border-emerald-600 bg-emerald-100/50 scale-[1.01]'
                : 'border-slate-300 hover:border-emerald-600 hover:bg-emerald-50/40 bg-slate-50/50'
            }`}
          >
            {imagePreview ? (
              <div className="flex flex-col items-center">
                <div className="relative group-hover:scale-[1.02] transition-transform">
                  <img
                    src={imagePreview}
                    alt="Found Item Preview"
                    className="max-h-48 rounded-lg object-contain mx-auto shadow-sm bg-white p-2 border border-slate-200"
                  />
                  <div className="absolute inset-0 bg-slate-900/40 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-bold gap-2">
                    <FolderOpen className="w-5 h-5" />
                    <span>Upload New Photo</span>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      fileInputRef.current?.click();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-100 hover:bg-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-700" />
                    Change Photo
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setImagePreview(null);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Remove Photo
                  </button>
                </div>
              </div>
            ) : (
              <div className="py-6 flex flex-col items-center">
                <div className="w-14 h-14 bg-emerald-100 group-hover:bg-emerald-200 text-emerald-700 rounded-full flex items-center justify-center mb-3 transition-colors">
                  <Camera className="w-7 h-7" />
                </div>
                <p className="text-sm font-bold text-slate-800 group-hover:text-emerald-700 transition-colors">
                  Upload Photo of Found Item
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Upload a clear image to help AI identify distinguishing markings
                </p>
                <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      fileInputRef.current?.click();
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Select Image from Device
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      cameraInputRef.current?.click();
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 border border-slate-300 transition-colors cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5 text-slate-600" /> Take Photo
                  </button>
                </div>
              </div>
            )}
          </div>

          {isAnalyzing && (
            <div className="flex items-center gap-2 mt-2 text-xs font-medium text-emerald-700 animate-pulse">
              <Sparkles className="w-4 h-4 text-emerald-600" />
              <span>Analyzing photo attributes with Gemini AI...</span>
            </div>
          )}
          {!isAnalyzing && detectionMessage && (
            <div
              className={`flex items-center gap-2 mt-2 text-xs font-medium ${
                detectionIsFallback ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {detectionIsFallback ? (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <CheckCircle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{detectionMessage}</span>
            </div>
          )}
        </div>

        {/* Item Name */}
        <div>
          <label className="block text-sm font-semibold text-slate-800 mb-1">
            Item Name <span className="text-red-500">*</span>
          </label>
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Calculus Textbook, Hydro Flask, Keys"
            className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm transition-all"
          />
        </div>

        {/* Category & Color */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm bg-white"
            >
              <option value="Electronics">Electronics / Headphones</option>
              <option value="Charger">Charger / Adapter</option>
              <option value="Water Bottle">Water Bottle / Tumbler</option>
              <option value="Bag / Backpack">Bag / Backpack</option>
              <option value="ID / Card">Student ID / Wallet / Cards</option>
              <option value="Keys">Keys / Keychain</option>
              <option value="Apparel">Apparel / Jacket / Hat</option>
              <option value="Books / Notes">Books / Notebooks</option>
              <option value="Jewelry / Watch">Jewelry / Watch</option>
              <option value="Other">Other</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Color</label>
            <input
              type="text"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              placeholder="e.g. Blue, Black, Silver"
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm"
            />
          </div>
        </div>

        {/* Brand & Model */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Brand (Optional)</label>
            <input
              type="text"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              placeholder="e.g. Apple, Dell, Hydro Flask"
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Model (Optional)</label>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="e.g. Inspiron 15, AirPods Pro"
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm"
            />
          </div>
        </div>

        {/* Found Location */}
        <div>
          <label className="block text-sm font-semibold text-slate-800 mb-1">
            Found Location <span className="text-red-500">*</span>
          </label>
          <div className="relative">
            <MapPin className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
            <input
              type="text"
              required
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="e.g. Science Building Room 204 / Library 2nd Floor"
              className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm"
            />
          </div>
        </div>

        {/* Date & Time */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Date Found</label>
            <div className="relative">
              <Calendar className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
              <input
                type="text"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                placeholder="YYYY-MM-DD or e.g. 29 September 2026"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm bg-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Approximate Time</label>
            <div className="relative">
              <Clock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
              <input
                type="text"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                placeholder="e.g. 11:00 AM"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm bg-white"
              />
            </div>
          </div>
        </div>

        {/* Description */}
        <div>
          <label className="block text-sm font-semibold text-slate-800 mb-1">Public Description</label>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe visible condition, where specifically it was sitting..."
            className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 outline-hidden text-sm resize-none"
          />
        </div>

        {/* Finder Contact Info */}
        <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Finder Information
            </span>
            <span className="text-[11px] text-emerald-700 font-medium">Logged-in session</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-slate-600 font-medium mb-1">Finder Name</label>
              <input
                type="text"
                value={finderName}
                onChange={(e) => setFinderName(e.target.value)}
                placeholder="Campus Citizen"
                className="w-full px-3 py-2 text-xs bg-white rounded-lg border border-slate-300 focus:border-emerald-500 outline-hidden"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-600 font-medium mb-1">Finder Email (Optional)</label>
              <input
                type="email"
                value={finderEmail}
                onChange={(e) => setFinderEmail(e.target.value)}
                placeholder="finder@campus.edu"
                className="w-full px-3 py-2 text-xs bg-white rounded-lg border border-slate-300 focus:border-emerald-500 outline-hidden"
              />
            </div>
          </div>
        </div>

        {/* SUBMIT BUTTON: REPORT ITEM AS FOUND */}
        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full py-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-base transition-colors shadow-sm disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
        >
          {isSubmitting ? (
            <>
              <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              <span>Saving Report & Comparing Lost Reports...</span>
            </>
          ) : (
            <span>REPORT ITEM AS FOUND</span>
          )}
        </button>
      </form>
    </div>
  );
};
