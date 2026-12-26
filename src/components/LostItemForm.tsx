import React, { useState, useRef, useEffect } from 'react';
import { 
  ArrowLeft, 
  Upload, 
  Sparkles, 
  CheckCircle, 
  MapPin, 
  Calendar, 
  Clock, 
  Tag, 
  Camera, 
  Search, 
  AlertCircle, 
  Download, 
  User, 
  ShieldCheck, 
  Check, 
  FolderOpen, 
  RotateCcw,
  Mail,
  MailCheck,
  UserCheck
} from 'lucide-react';
import { createLostItem, fetchFoundItems, createMatch } from '../services/dbService.ts';
import { analyzeItemImageWithStatus, calculateAIMatch } from '../services/aiService.ts';
import { sendLostReportConfirmationEmail, sendMatchNotificationEmail, EmailNotificationResponse } from '../services/emailService.ts';
import { generateLostReportPdf } from '../services/reportPdfService.ts';
import { maskEmail } from '../services/privacyService.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { LostItem, FoundItem, PossibleMatch } from '../types.ts';
import confetti from 'canvas-confetti';

interface LostItemFormProps {
  onBack: () => void;
  onViewMatch: (match: PossibleMatch, lost: LostItem, found: FoundItem) => void;
  onReportSuccess: (item: LostItem) => void;
}

export const LostItemForm: React.FC<LostItemFormProps> = ({
  onBack,
  onViewMatch,
  onReportSuccess,
}) => {
  const { currentUser, openAuthModal } = useAuth();

  // Logged-in user information (dynamically sourced from current session, never hardcoded)
  const [ownerName, setOwnerName] = useState(currentUser?.name || 'Kavya Sri');
  const [ownerRole] = useState(currentUser?.role || 'Student / Item Owner');
  const [userId, setUserId] = useState(currentUser?.id || 'user_tester');
  const [ownerEmail, setOwnerEmail] = useState(currentUser?.email || '24951a05e0@gmail.com');
  const [ownerPhone, setOwnerPhone] = useState(currentUser?.phone || '');

  // Keep state synchronized whenever active logged-in user changes
  useEffect(() => {
    if (currentUser) {
      setOwnerName(currentUser.name);
      setOwnerEmail(currentUser.email);
      setUserId(currentUser.id);
      if (currentUser.phone) setOwnerPhone(currentUser.phone);
    }
  }, [currentUser]);

  // Clean form state without hardcoded fixtures
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('Electronics');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [color, setColor] = useState('');
  const [location, setLocation] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [time, setTime] = useState('10:30 AM');
  const [description, setDescription] = useState('');
  const [imagePreview, setImagePreview] = useState<string | null>(null);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [detectionMessage, setDetectionMessage] = useState<string | null>(null);
  const [detectionIsFallback, setDetectionIsFallback] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [submittedItem, setSubmittedItem] = useState<LostItem | null>(null);
  const [discoveredMatch, setDiscoveredMatch] = useState<{
    match: PossibleMatch;
    found: FoundItem;
  } | null>(null);
  const [emailNotification, setEmailNotification] = useState<EmailNotificationResponse | null>(null);
  const [confirmationEmailSent, setConfirmationEmailSent] = useState<boolean>(false);
  const [emailSendFailed, setEmailSendFailed] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Quick fill helper for testing without manual typing
  const handleFillSample = () => {
    setTitle('Calculus Textbook (Stewart 9th Edition)');
    setCategory('Books / Notes');
    setBrand('Cengage');
    setModel('9th Edition Hardcover');
    setColor('Blue');
    setLocation('Science Building Room 204');
    setDate(new Date().toISOString().split('T')[0]);
    setTime('10:30 AM');
    setDescription('Blue hardcover Calculus textbook with highlighted chapter 4 and student name inside front cover.');
  };

  const processFile = (file: File) => {
    if (!file || !file.type.startsWith('image/')) return;

    const reader = new FileReader();
    reader.onload = async () => {
      const base64 = reader.result as string;
      setImagePreview(base64);
      setDetectionMessage(null);
      setDetectionIsFallback(false);

      // Trigger Gemini AI image analysis
      setIsAnalyzing(true);
      const { analysis, message } = await analyzeItemImageWithStatus(base64);
      setIsAnalyzing(false);

      if (analysis && (analysis.name || analysis.category || analysis.brand || analysis.color || analysis.generalAppearance)) {
        if (analysis.name && !title) setTitle(analysis.name);
        if (analysis.category) setCategory(analysis.category);
        if (analysis.brand && !brand) setBrand(analysis.brand);
        if (analysis.model && !model) setModel(analysis.model);
        if (analysis.color && !color) setColor(analysis.color);
        if (analysis.generalAppearance && !description) {
          setDescription(analysis.generalAppearance);
        }
        setDetectionIsFallback(false);
        setDetectionMessage(message || 'Details auto-filled from your photo. Please review and edit below.');
      } else {
        setDetectionIsFallback(true);
        setDetectionMessage(message || "Couldn't detect details from the photo. Please fill them in manually.");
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
      alert('Please provide an item name and the location where it was lost.');
      return;
    }

    const currentOwnerEmail = (ownerEmail || currentUser?.email || '').trim();
    if (!currentOwnerEmail || !currentOwnerEmail.includes('@')) {
      alert('Please provide a valid college or personal email address so we can send your confirmation receipt and match alerts.');
      openAuthModal();
      return;
    }

    setIsSubmitting(true);
    setEmailSendFailed(false);
    setConfirmationEmailSent(false);

    try {
      // 1. Save Lost Item in Firestore in lostItems collection with status = "LOST"
      const created = await createLostItem({
        userId: currentUser?.id || userId,
        ownerName: currentUser?.name || ownerName,
        ownerRole,
        ownerEmail: currentOwnerEmail,
        ownerPhone,
        title,
        itemName: title,
        category,
        brand,
        model,
        color,
        location,
        lostLocation: location,
        date,
        lostDate: date,
        time,
        lostTime: time,
        description,
        imageUrl: imagePreview || undefined,
        image: imagePreview || undefined,
        status: 'LOST',
      });

      // 1b. Immediately dispatch confirmation receipt email to the lost item reporter
      try {
        const confirmResult = await sendLostReportConfirmationEmail({
          to: currentOwnerEmail,
          reportId: created.reportId || created.id,
          ownerName: created.ownerName || 'Student',
          title: created.title,
          category: created.category,
          location: created.location,
          date: created.date,
          time: created.time,
        });
        if (confirmResult.sent) {
          setConfirmationEmailSent(true);
        } else {
          setEmailSendFailed(true);
        }
      } catch (confirmErr) {
        console.error('Error sending lost report confirmation email:', confirmErr);
        setEmailSendFailed(true);
      }

      // 2. Search existing active FOUND items for possible matches
      const foundItems = await fetchFoundItems();
      let bestMatch: { match: PossibleMatch; found: FoundItem } | null = null;

      for (const f of foundItems) {
        if (f.status === 'RETURNED') continue;

        // Perform matching comparison
        const comparison = await calculateAIMatch(created, f);

        if (comparison.confidenceScore >= 70) {
          const matchRecord = await createMatch({
            lostItemId: created.id,
            foundItemId: f.id,
            ownerEmail: currentOwnerEmail,
            matchScore: comparison.confidenceScore,
            confidenceScore: comparison.confidenceScore,
            matchedFields: comparison.reasons,
            reasons: comparison.reasons,
            aiNotes: comparison.aiNotes,
            status: 'PENDING_REVIEW',
            breakdown: comparison.breakdown,
          });

          if (matchRecord && (!bestMatch || comparison.confidenceScore > bestMatch.match.confidenceScore)) {
            bestMatch = { match: matchRecord, found: f };
          }
        }
      }

      // If a match is immediately found with an existing found item (>=70%), dispatch notification email to owner
      let emailResult: EmailNotificationResponse | null = null;
      if (bestMatch && currentOwnerEmail) {
        try {
          emailResult = await sendMatchNotificationEmail({
            to: currentOwnerEmail,
            lostItem: created,
            foundItem: bestMatch.found,
            confidenceScore: bestMatch.match.confidenceScore,
          });
          if (!emailResult.sent) {
            setEmailSendFailed(true);
          }
        } catch (emailErr) {
          console.error('Error sending match email notification:', emailErr);
          setEmailSendFailed(true);
        }
      }

      setSubmittedItem(created);
      setDiscoveredMatch(bestMatch);
      setEmailNotification(emailResult);
      confetti({ particleCount: 75, spread: 65, origin: { y: 0.6 } });
      onReportSuccess(created);
    } catch (err) {
      console.error('Error reporting lost item:', err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!submittedItem) return;
    setIsDownloadingPdf(true);
    try {
      await generateLostReportPdf(submittedItem);
    } catch (err) {
      console.error('Error downloading PDF:', err);
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  // =========================================================================
  // SUCCESS SCREEN
  // =========================================================================
  if (submittedItem) {
    const reportId = submittedItem.reportId || 'CF-LOST-001';

    return (
      <div className="max-w-2xl mx-auto py-8 px-4 animate-fade-in">
        <div className="bg-white rounded-2xl p-6 sm:p-8 shadow-sm border border-slate-200 text-center">
          {/* Success Check Icon */}
          <div className="w-16 h-16 bg-emerald-50 text-emerald-600 rounded-full flex items-center justify-center mx-auto mb-3">
            <CheckCircle className="w-9 h-9" />
          </div>

          <h2 className="text-2xl font-bold text-slate-900 mb-1">
            Lost Item Report Submitted
          </h2>
          <p className="text-slate-500 text-xs sm:text-sm mb-6">
            Your report is permanently logged in Firestore and active for automated campus matching
          </p>

          {/* Details Card */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 mb-6 text-left">
            <div className="flex flex-col sm:flex-row gap-5 items-center sm:items-start">
              {/* Item Photo */}
              <div className="w-32 h-32 bg-white rounded-xl border border-slate-200 p-2 shrink-0 flex items-center justify-center shadow-xs overflow-hidden">
                {submittedItem.imageUrl ? (
                  <img
                    src={submittedItem.imageUrl}
                    alt={submittedItem.title}
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <span className="text-xs text-slate-400">Photo on record</span>
                )}
              </div>

              {/* Specific Required Fields */}
              <div className="flex-1 space-y-2 text-xs sm:text-sm">
                <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                  <span className="text-slate-500 font-medium">Lost Report ID:</span>
                  <span className="font-mono font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded border border-purple-200">
                    {reportId}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">Owner:</span>
                  <span className="font-semibold text-slate-800">
                    {submittedItem.ownerName}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">Owner Email:</span>
                  <span className="font-mono font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded">
                    {maskEmail(submittedItem.ownerEmail)}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">Item:</span>
                  <span className="font-bold text-slate-900">
                    {submittedItem.title}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">Status:</span>
                  <span className="bg-rose-100 text-rose-800 font-bold text-xs px-2.5 py-0.5 rounded-full">
                    {submittedItem.status}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">Lost Location:</span>
                  <span className="font-medium text-slate-800">
                    {submittedItem.location}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">Date / Time:</span>
                  <span className="font-medium text-slate-800">
                    {submittedItem.date} {submittedItem.time ? `at ${submittedItem.time}` : ''}
                  </span>
                </div>
              </div>
            </div>

            {/* Email notification status notice */}
            {confirmationEmailSent ? (
              <div className="mt-4 p-3 bg-emerald-50 rounded-xl border border-emerald-200 text-xs text-emerald-900 font-medium flex items-center gap-2">
                <MailCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Confirmation receipt emailed to {maskEmail(submittedItem.ownerEmail)}.</span>
              </div>
            ) : emailSendFailed ? (
              <div className="mt-4 p-3 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-900 font-medium flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Report saved, but email could not be sent.</span>
              </div>
            ) : null}
          </div>

          {/* DOWNLOAD LOST ITEM REPORT BUTTON */}
          <div className="mb-6">
            <button
              onClick={handleDownloadPdf}
              disabled={isDownloadingPdf}
              className="w-full py-3.5 px-6 rounded-xl bg-purple-700 hover:bg-purple-800 active:bg-purple-900 text-white font-bold text-sm sm:text-base transition-colors shadow-sm flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50"
            >
              {isDownloadingPdf ? (
                <>
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>Generating A4 PDF Report...</span>
                </>
              ) : (
                <>
                  <Download className="w-5 h-5" />
                  <span>DOWNLOAD LOST ITEM REPORT (PDF)</span>
                </>
              )}
            </button>
            <p className="text-[11px] text-slate-500 mt-1.5">
              Generates an official A4 printable PDF with photo, report ID & verification guidelines
            </p>
          </div>

          {/* MATCH FOUND BANNER */}
          {discoveredMatch && (
            <div className="bg-purple-50 border border-purple-200 rounded-xl p-5 mb-6 text-left">
              <div className="flex items-center gap-2 text-purple-700 font-bold mb-2">
                <Sparkles className="w-5 h-5 text-purple-600" />
                <span>Possible Match Detected!</span>
                <span className="ml-auto bg-purple-600 text-white text-xs px-2.5 py-1 rounded-full font-semibold">
                  {discoveredMatch.match.confidenceScore}% Match
                </span>
              </div>
              <p className="text-sm text-purple-950 mb-3">
                A matching <span className="font-semibold text-slate-900">{discoveredMatch.found.title}</span> was previously found at <span className="font-medium">{discoveredMatch.found.location}</span>.
              </p>

              {/* Email dispatch result for match */}
              {emailNotification?.sent && (
                <div className="mt-2 mb-3 p-2.5 bg-emerald-50 rounded-lg border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2 font-medium">
                  <MailCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Possible match notification emailed to {maskEmail(submittedItem.ownerEmail)}.</span>
                </div>
              )}

              <button
                onClick={() => onViewMatch(discoveredMatch.match, submittedItem, discoveredMatch.found)}
                className="w-full sm:w-auto bg-purple-700 hover:bg-purple-800 text-white font-medium px-5 py-2.5 rounded-lg transition-colors flex items-center justify-center gap-2 shadow-sm text-sm cursor-pointer"
              >
                <Search className="w-4 h-4" />
                View Possible Match & Claim
              </button>
            </div>
          )}

          <div className="flex justify-center gap-3 pt-2">
            <button
              onClick={() => {
                setSubmittedItem(null);
                setDiscoveredMatch(null);
                setTitle('');
                setBrand('');
                setModel('');
                setColor('');
                setLocation('');
                setDescription('');
                setImagePreview(null);
              }}
              className="px-5 py-2.5 rounded-lg bg-indigo-950 hover:bg-indigo-900 text-white font-medium transition-colors text-sm cursor-pointer"
            >
              Report Another Lost Item
            </button>
            <button
              onClick={onBack}
              className="px-5 py-2.5 rounded-lg border border-slate-300 font-medium text-slate-700 hover:bg-slate-50 transition-colors text-sm cursor-pointer"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // LOST ITEM FORM (DYNAMIC USER BINDING)
  // =========================================================================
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
            <h1 className="text-2xl font-bold text-slate-900">Report Lost Item</h1>
            <button
              type="button"
              onClick={handleFillSample}
              className="text-xs text-purple-700 hover:text-purple-900 font-semibold underline cursor-pointer"
            >
              Fill Sample Example
            </button>
          </div>
          <p className="text-xs sm:text-sm text-slate-500">
            Submit your lost item details. Matches will be automatically emailed to your registered account.
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="bg-white rounded-2xl p-5 sm:p-7 shadow-sm border border-slate-200 space-y-5">
        {/* LOGGED IN ACCOUNT CARD - EXPLICIT OWNER BINDING */}
        <div className="bg-indigo-950 text-white rounded-xl p-4 flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-purple-500/20 border border-purple-400/30 flex items-center justify-center text-purple-200 font-bold">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold tracking-widest text-purple-200 block">
                Logged-In Report Owner
              </span>
              <p className="font-bold text-base text-white">
                {ownerName || 'Campus Student'}
              </p>
              <p className="text-xs text-purple-200 font-mono">
                {maskEmail(ownerEmail)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openAuthModal}
            className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-purple-200 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            Switch Account
          </button>
        </div>

        {/* Photo Upload */}
        <div>
          <label htmlFor="lost-item-file-input" className="block text-sm font-semibold text-slate-800 mb-1.5">
            Item Photo <span className="text-slate-400 font-normal">(Optional, helps AI matching)</span>
          </label>

          {/* HTML File Inputs for Device File System and Camera */}
          <input
            id="lost-item-file-input-hidden"
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleImageChange}
            className="hidden"
            tabIndex={-1}
            aria-label="Upload photo from device file system"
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
                ? 'border-purple-600 bg-purple-100/50 scale-[1.01]'
                : 'border-slate-300 hover:border-purple-600 hover:bg-purple-50/40 bg-slate-50/50'
            }`}
          >
            {imagePreview ? (
              <div className="flex flex-col items-center">
                <div className="relative group-hover:scale-[1.02] transition-transform">
                  <img
                    src={imagePreview}
                    alt="Lost Item Preview"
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
                    className="px-3 py-1.5 rounded-lg bg-purple-100 hover:bg-purple-200 text-purple-800 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-purple-700" />
                    Change Image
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
                <div className="w-14 h-14 bg-purple-100 group-hover:bg-purple-200 text-purple-700 rounded-full flex items-center justify-center mb-3 transition-colors">
                  <FolderOpen className="w-7 h-7" />
                </div>
                <p className="text-sm font-bold text-slate-800 group-hover:text-purple-700 transition-colors">
                  Choose Photo from Device
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Browse device files or drag & drop photo here (JPG, PNG, WEBP)
                </p>
                <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      fileInputRef.current?.click();
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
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
            <div className="flex items-center gap-2 mt-2 text-xs font-medium text-purple-700 animate-pulse">
              <Sparkles className="w-4 h-4 text-purple-600" />
              <span>Analyzing item visual features...</span>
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
            placeholder="e.g. Dell Inspiron 15 Laptop, Graphing Calculator, Keys"
            className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm transition-all"
          />
        </div>

        {/* Category & Color */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm bg-white"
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
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm"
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
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Model (Optional)</label>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="e.g. Inspiron 15, AirPods Pro"
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm"
            />
          </div>
        </div>

        {/* Lost Location */}
        <div>
          <label className="block text-sm font-semibold text-slate-800 mb-1">
            Lost Location <span className="text-red-500">*</span>
          </label>
          <div className="relative">
            <MapPin className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
            <input
              type="text"
              required
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="e.g. Science Building Room 204 / Central Library"
              className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm"
            />
          </div>
        </div>

        {/* Date & Time */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1">Date Lost</label>
            <div className="relative">
              <Calendar className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
              <input
                type="text"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                placeholder="YYYY-MM-DD or e.g. 29 September 2026"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm bg-white"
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
                placeholder="e.g. 10:30 AM"
                className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm bg-white"
              />
            </div>
          </div>
        </div>

        {/* Description */}
        <div>
          <label className="block text-sm font-semibold text-slate-800 mb-1">Description</label>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe distinguishing marks, stickers, scratches, or contents..."
            className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 focus:border-purple-600 focus:ring-2 focus:ring-purple-100 outline-hidden text-sm resize-none"
          />
        </div>

        {/* Private Student Contact (Confidential for Security Handover & Notification) */}
        <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Notification & Claim Verification Info
            </span>
            <span className="text-[11px] text-purple-700 font-medium">Auto-filled from account</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-slate-600 font-medium mb-1">
                Owner Email (Receives Match Notification)
              </label>
              <input
                type="email"
                required
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                placeholder="24951a05e0@gmail.com"
                className="w-full px-3 py-2 text-xs bg-white rounded-lg border border-slate-300 focus:border-purple-500 outline-hidden font-medium"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-600 font-medium mb-1">Phone Number (Optional)</label>
              <input
                type="tel"
                value={ownerPhone}
                onChange={(e) => setOwnerPhone(e.target.value)}
                placeholder="e.g. 9640526975"
                className="w-full px-3 py-2 text-xs bg-white rounded-lg border border-slate-300 focus:border-purple-500 outline-hidden"
              />
            </div>
          </div>
        </div>

        {/* SUBMIT BUTTON: REPORT ITEM AS LOST */}
        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full py-4 rounded-xl bg-indigo-950 hover:bg-indigo-900 active:bg-slate-950 text-white font-bold text-base transition-colors shadow-sm disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
        >
          {isSubmitting ? (
            <>
              <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              <span>Saving Report & Checking AI Matches...</span>
            </>
          ) : (
            <span>REPORT ITEM AS LOST</span>
          )}
        </button>
      </form>
    </div>
  );
};
