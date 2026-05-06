import React, { useState, useMemo, useEffect } from 'react';
import { 
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  ComposedChart, Bar, Legend, ReferenceLine
} from 'recharts';
import { AlertTriangle, DollarSign, Package, Clock, TrendingDown, Info, Upload, FileSpreadsheet, CheckCircle2, XCircle, Database, Save } from 'lucide-react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import * as XLSX from 'xlsx';
import { auth, db } from './firebase';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult, GoogleAuthProvider, signOut, User, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification } from 'firebase/auth';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// --- Error Handling ---
enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// --- Constants & Helper Functions ---

const UTILIZATION_RATES: Record<string, number> = {
  '<22': 0,
  '22-28': 0.44,
  '28-36': 0.76,
  '36-44': 1.16,
  '44-52': 1.58,
  '>52': 1.88,
};

function getCommission(price: number) {
  if (price <= 15) return Math.max(0.3, price * 0.05);
  if (price <= 20) return Math.max(0.3, price * 0.10);
  return Math.max(0.3, price * 0.17);
}

function getAgedFeePerUnit(age: number, volume: number) {
  if (age < 271) return 0;
  if (age <= 300) return 5.45 * volume;
  if (age <= 330) return 5.70 * volume;
  if (age <= 365) return 5.90 * volume;
  if (age <= 455) return Math.max(volume * 6.90, 0.30);
  return Math.max(volume * 7.90, 0.35);
}

function getDisposalFee(weight: number) {
  if (weight <= 0.5) return 0.84;
  if (weight <= 1.0) return 1.53;
  if (weight <= 2.0) return 2.27;
  return 2.89 + Math.ceil(weight - 2.0) * 1.06;
}

function getLiquidationProcessingFee(weight: number) {
  if (weight <= 0.5) return 0.25;
  if (weight <= 1.0) return 0.30;
  if (weight <= 2.0) return 0.35;
  return 0.40 + Math.ceil(weight - 2.0) * 0.20;
}

// --- Components ---

function Card({ className, children }: { className?: string, children: React.ReactNode }) {
  return (
    <div className={cn("bg-slate-900 border border-slate-800 rounded-xl shadow-sm", className)}>
      {children}
    </div>
  );
}

function FormGroup({ label, children, tooltip }: { label: string, children: React.ReactNode, tooltip?: string }) {
  return (
    <div className="mb-4">
      <label className="text-xs font-medium text-slate-400 mb-1.5 flex items-center gap-1.5">
        {label}
        {tooltip && <Info className="w-3.5 h-3.5 text-slate-500" title={tooltip} />}
      </label>
      {children}
    </div>
  );
}

function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input 
      className={cn(
        "w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-200",
        "focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 outline-none transition-all",
        className
      )} 
      {...props} 
    />
  );
}

function Select({ className, children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select 
      className={cn(
        "w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-200",
        "focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 outline-none transition-all appearance-none",
        className
      )} 
      {...props}
    >
      {children}
    </select>
  );
}

function StatCard({ title, value, subtext, icon: Icon, valueColor = "text-slate-100" }: any) {
  return (
    <Card className="p-5 flex flex-col justify-between relative overflow-hidden">
      <div className="flex justify-between items-start mb-4">
        <h3 className="text-sm font-medium text-slate-400">{title}</h3>
        <div className="p-2 bg-slate-800/50 rounded-lg">
          <Icon className="w-4 h-4 text-slate-400" />
        </div>
      </div>
      <div>
        <div className={cn("text-2xl font-bold tracking-tight mb-1", valueColor)}>{value}</div>
        {subtext && <div className="text-xs text-slate-500">{subtext}</div>}
      </div>
    </Card>
  );
}

// --- Main App ---

export default function App() {
  // 1. Sunk Costs & Attributes
  const [unitCost, setUnitCost] = useState(5.0);
  const [inboundFee, setInboundFee] = useState(1.0);
  const [fbaFee, setFbaFee] = useState(3.5);
  const [volume, setVolume] = useState(0.1);
  const [weight, setWeight] = useState(0.8);

  // 2. Inventory Status
  const [inventoryBatches, setInventoryBatches] = useState([
    { id: 'tier1', label: '< 270 天 (按180天算)', defaultAge: 180, quantity: 800 },
    { id: 'tier2', label: '271 - 300 天', defaultAge: 271, quantity: 200 },
    { id: 'tier3', label: '301 - 330 天', defaultAge: 301, quantity: 0 },
    { id: 'tier4', label: '331 - 365 天', defaultAge: 331, quantity: 0 },
    { id: 'tier5', label: '366 - 455 天', defaultAge: 366, quantity: 0 },
    { id: 'tier6', label: '> 455 天', defaultAge: 456, quantity: 0 },
  ]);
  const [startDate, setStartDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [utilization, setUtilization] = useState('22-28');

  // Firebase Auth
  const [user, setUser] = useState<User | null>(null);
  const [isWhitelisted, setIsWhitelisted] = useState(false);
  
  // Auth Modal State
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  // Whitelist Management Modal
  const [showWhitelistModal, setShowWhitelistModal] = useState(false);
  const [whitelistEmailInput, setWhitelistEmailInput] = useState('');
  const [isAddingWhitelist, setIsAddingWhitelist] = useState(false);

  useEffect(() => {
    // Restore getRedirectResult to catch redirect errors explicitly
    getRedirectResult(auth).then((result) => {
      if (result?.user) {
        setShowAuthModal(false);
      }
    }).catch((err: any) => {
      console.error("Redirect login error:", err);
      if (err.code === 'auth/unauthorized-domain') {
        alert('登录失败：当前域名未被授权。请前往 Firebase Console 添加。');
      } else if (err.code !== 'auth/popup-closed-by-user') {
        alert('重定向登录失败：' + (err.message || '未知错误，请检查控制台。'));
      }
    });

    return onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (currentUser?.email) {
        if (currentUser.email === 'greenerflagshipstore@gmail.com') {
          setIsWhitelisted(true);
        } else {
          try {
            const whitelistRef = doc(db, 'allowed_users', currentUser.email);
            const docSnap = await getDoc(whitelistRef);
            setIsWhitelisted(docSnap.exists());
            if (!docSnap.exists()) {
               alert(`登录成功，但您的邮箱（${currentUser.email}）未在白名单中，无法访问数据。请联系管理员将此邮箱加入白名单。`);
               signOut(auth);
            }
          } catch (err) {
            console.error('Failed to check whitelist', err);
            setIsWhitelisted(false);
          }
        }
      } else {
        setIsWhitelisted(false);
      }
    });
  }, []);

  const handleGoogleLogin = () => {
    // 移除 async/await 以防止浏览器因为生命周期延迟而拦截弹窗
    const provider = new GoogleAuthProvider();
    signInWithPopup(auth, provider)
      .then(() => {
        setShowAuthModal(false);
      })
      .catch((err: any) => {
        console.error("Login failed:", err);
        if (err.code === 'auth/unauthorized-domain') {
          alert('登录失败：当前域名未被授权。请前往 Firebase Console 添加。');
        } else if (err.code === 'auth/popup-blocked') {
          // Fallback to redirect directly without async/await delays
          signInWithRedirect(auth, provider).catch(redirectErr => {
            alert('重定向登录失败：' + (redirectErr.message || '未知错误'));
          });
        } else if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') {
          alert('登录失败：' + (err.message || '未知错误，请检查控制台。'));
        }
      });
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setIsAuthenticating(true);
    try {
      if (authMode === 'login') {
        const cred = await signInWithEmailAndPassword(auth, authEmail, authPassword);
        if (!cred.user.emailVerified && cred.user.email !== 'greenerflagshipstore@gmail.com') {
          try { await sendEmailVerification(cred.user); } catch (e) {}
          setAuthError('您的邮箱还未验证。已向您重发验证邮件，请点击邮件链接验证后重新登录！');
          await signOut(auth);
          setIsAuthenticating(false);
          return;
        }
        setShowAuthModal(false);
      } else {
        const cred = await createUserWithEmailAndPassword(auth, authEmail, authPassword);
        try { await sendEmailVerification(cred.user); } catch (e) {}
        alert('注册成功！为了保证数据库安全，我们已经向您的邮箱发送了验证邮件。\n\n请前往邮箱（可能在垃圾邮件中）完成验证后，再次登录即可。');
        await signOut(auth);
        setShowAuthModal(false);
      }
      setAuthPassword(''); // clear password field
    } catch (err: any) {
      console.error("Email auth failed:", err);
      setAuthError(err.message || '认证失败，请重试');
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleLogout = () => signOut(auth);

  const handleAddWhitelist = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailToAdd = whitelistEmailInput.trim().toLowerCase();
    if (!emailToAdd) return;
    
    setIsAddingWhitelist(true);
    try {
      await setDoc(doc(db, 'allowed_users', emailToAdd), {
        addedAt: serverTimestamp()
      });
      alert(`成功将 ${emailToAdd} 加入白名单！`);
      setWhitelistEmailInput('');
      setShowWhitelistModal(false);
    } catch (err: any) {
      console.error('Failed to add whitelist:', err);
      if (err.message && err.message.includes('Missing or insufficient permissions')) {
        alert('没有权限添加白名单，只有主账号可以操作。');
      } else {
        alert('添加失败：' + err.message);
      }
    } finally {
      setIsAddingWhitelist(false);
    }
  };

  // 3. File Upload & ASIN Sync
  const [asin, setAsin] = useState('');
  const [uploadedData, setUploadedData] = useState<any[][] | null>(null);
  const [fileName, setFileName] = useState('');
  const [syncStatus, setSyncStatus] = useState<'idle' | 'success' | 'not_found'>('idle');

  const [costUploadedData, setCostUploadedData] = useState<any[][] | null>(null);
  const [costFileName, setCostFileName] = useState('');
  const [costSyncStatus, setCostSyncStatus] = useState<'idle' | 'success' | 'not_found'>('idle');

  const [dbSyncStatus, setDbSyncStatus] = useState<'idle' | 'loading' | 'success' | 'not_found'>('idle');

  useEffect(() => {
    if (!asin.trim() || !uploadedData) {
      setSyncStatus('idle');
      return;
    }

    const targetAsin = asin.trim().toUpperCase();
    // Column C is index 2
    const row = uploadedData.find(r => r[2]?.toString().trim().toUpperCase() === targetAsin);

    if (row) {
      const length = parseFloat(row[10]) || 0; // K
      const width = parseFloat(row[11]) || 0;  // L
      const height = parseFloat(row[12]) || 0; // M
      const itemWeight = parseFloat(row[15]) || 0; // P
      const rawFbaFee = row[25]; // Z
      
      const parsedFbaFee = typeof rawFbaFee === 'string' ? parseFloat(rawFbaFee.replace(/[^0-9.-]+/g,"")) : parseFloat(rawFbaFee) || 0;

      const calcVolume = (length * width * height) / 1728;
      const dimWeight = (length * width * height) / 139;
      const calcWeight = Math.max(itemWeight, dimWeight);

      if (calcVolume > 0) setVolume(Number(calcVolume.toFixed(4)));
      if (calcWeight > 0) setWeight(Number(calcWeight.toFixed(2)));
      if (parsedFbaFee > 0) setFbaFee(Number(parsedFbaFee.toFixed(2)));
      
      setSyncStatus('success');
    } else {
      setSyncStatus('not_found');
    }
  }, [asin, uploadedData]);

  useEffect(() => {
    if (!asin.trim() || !costUploadedData) {
      setCostSyncStatus('idle');
      return;
    }

    const targetAsin = asin.trim().toUpperCase();
    // Column C is index 2
    const row = costUploadedData.find(r => r[2]?.toString().trim().toUpperCase() === targetAsin);

    if (row) {
      const rawUnitCost = row[13]; // N
      const rawInboundFee = row[14]; // O
      
      const parsedUnitCost = typeof rawUnitCost === 'string' ? parseFloat(rawUnitCost.replace(/[^0-9.-]+/g,"")) : parseFloat(rawUnitCost) || 0;
      const parsedInboundFee = typeof rawInboundFee === 'string' ? parseFloat(rawInboundFee.replace(/[^0-9.-]+/g,"")) : parseFloat(rawInboundFee) || 0;

      if (parsedUnitCost > 0) setUnitCost(Number(parsedUnitCost.toFixed(2)));
      if (parsedInboundFee > 0) setInboundFee(Number(parsedInboundFee.toFixed(2)));
      
      setCostSyncStatus('success');
    } else {
      setCostSyncStatus('not_found');
    }
  }, [asin, costUploadedData]);

  useEffect(() => {
    if (!asin.trim() || !user || !isWhitelisted) {
      setDbSyncStatus('idle');
      return;
    }
    const targetAsin = asin.trim().toUpperCase();
    
    const fetchDb = async () => {
      setDbSyncStatus('loading');
      const docPath = `team_asin_data/${targetAsin}`;
      try {
        const docRef = doc(db, 'team_asin_data', targetAsin);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const data = docSnap.data();
          setUnitCost(data.unitCost);
          setInboundFee(data.inboundFee);
          setFbaFee(data.fbaFee);
          setVolume(data.volume);
          setWeight(data.weight);
          
          setInventoryBatches(prev => {
            const next = [...prev];
            next[0].quantity = data.tier1 ?? next[0].quantity;
            next[1].quantity = data.tier2 ?? next[1].quantity;
            next[2].quantity = data.tier3 ?? next[2].quantity;
            next[3].quantity = data.tier4 ?? next[3].quantity;
            next[4].quantity = data.tier5 ?? next[4].quantity;
            next[5].quantity = data.tier6 ?? next[5].quantity;
            return next;
          });

          setDbSyncStatus('success');
        } else {
          setDbSyncStatus('not_found');
        }
      } catch (err: any) {
         if (err.message && err.message.includes('Missing or insufficient permissions')) {
            handleFirestoreError(err, OperationType.GET, docPath);
         }
         console.error(err);
         setDbSyncStatus('not_found');
      }
    };

    const timer = setTimeout(fetchDb, 500);
    return () => clearTimeout(timer);
  }, [asin, user, isWhitelisted]);

  const handleSaveToDB = async () => {
    if (!user || (!isWhitelisted) || !asin.trim()) return alert('请先登录并确保有权限，再输入ASIN');
    const targetAsin = asin.trim().toUpperCase();
    const docPath = `team_asin_data/${targetAsin}`;
    try {
      const docRef = doc(db, 'team_asin_data', targetAsin);
      
      const payload: any = {
        unitCost,
        inboundFee,
        fbaFee,
        volume,
        weight,
        tier1: inventoryBatches[0].quantity,
        tier2: inventoryBatches[1].quantity,
        tier3: inventoryBatches[2].quantity,
        tier4: inventoryBatches[3].quantity,
        tier5: inventoryBatches[4].quantity,
        tier6: inventoryBatches[5].quantity,
        updatedBy: user.email,
        updatedAt: serverTimestamp(),
      };
      
      const existing = await getDoc(docRef);
      if (!existing.exists()) {
        payload.createdAt = serverTimestamp();
      }
      
      await setDoc(docRef, payload, { merge: true });
      alert('已保存到团队数据库！');
      setDbSyncStatus('success');
    } catch (err: any) {
      if (err.message && err.message.includes('Missing or insufficient permissions')) {
         handleFirestoreError(err, OperationType.WRITE, docPath);
      }
      console.error(err);
      alert('保存失败：' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (evt) => {
      const bstr = evt.target?.result;
      const wb = XLSX.read(bstr, { type: 'binary' });
      const wsname = wb.SheetNames[0];
      const ws = wb.Sheets[wsname];
      const data = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
      setUploadedData(data);
    };
    reader.readAsBinaryString(file);
  };

  const handleCostFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCostFileName(file.name);
    const reader = new FileReader();
    reader.onload = (evt) => {
      const bstr = evt.target?.result;
      const wb = XLSX.read(bstr, { type: 'binary' });
      const wsname = wb.SheetNames[0];
      const ws = wb.Sheets[wsname];
      const data = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
      setCostUploadedData(data);
    };
    reader.readAsBinaryString(file);
  };

  // 4. Clearance Strategy
  const [targetPrice, setTargetPrice] = useState(12.99);
  const [adPercent, setAdPercent] = useState(15);
  const [dailySales, setDailySales] = useState(10);

  // --- Calculations ---
  const simulation = useMemo(() => {
    const commission = getCommission(targetPrice);
    const adFee = targetPrice * (adPercent / 100);
    const unitGrossMargin = targetPrice - commission - adFee - fbaFee;
    
    const totalInventory = inventoryBatches.reduce((sum, b) => sum + (Number(b.quantity) || 0), 0);
    const principalPerUnit = unitCost + inboundFee + 0.5; // 0.5 is placement fee
    const totalPrincipal = totalInventory * principalPerUnit;
    
    const unitDisposalFee = getDisposalFee(weight);
    const totalDisposalCost = totalInventory * unitDisposalFee;
    const disposalLoss = -(totalPrincipal + totalDisposalCost);

    // Liquidation
    const grossRecoveryValue = targetPrice * 0.05;
    const liquidationReferralFee = grossRecoveryValue * 0.15;
    const liquidationProcessingFee = getLiquidationProcessingFee(weight);
    const netRecoveryPerUnit = grossRecoveryValue - liquidationReferralFee - liquidationProcessingFee;
    const totalLiquidationRecovery = totalInventory * netRecoveryPerUnit;
    const liquidationLoss = totalLiquidationRecovery - totalPrincipal;

    let currentBatches = inventoryBatches
      .map(b => ({ age: b.defaultAge, quantity: Number(b.quantity) || 0 }))
      .filter(b => b.quantity > 0);

    let currentTotalInventory = totalInventory;
    
    // Parse start date safely
    let currentDate = new Date(startDate + 'T00:00:00');
    if (isNaN(currentDate.getTime())) {
      currentDate = new Date();
    }

    let totalDays = 0;
    let totalNetCashFlow = 0;
    const monthlyData: Record<string, any> = {};
    const MAX_DAYS = 1095; // Cap simulation at 3 years to prevent infinite loops if sales are 0

    while (currentTotalInventory > 0.001 && totalDays < MAX_DAYS) {
      const year = currentDate.getFullYear();
      const month = currentDate.getMonth() + 1;
      const daysInMonth = new Date(year, month, 0).getDate();
      const monthKey = `${year}-${month.toString().padStart(2, '0')}`;

      if (!monthlyData[monthKey]) {
        monthlyData[monthKey] = {
          month: monthKey,
          daysCounted: 0,
          sold: 0,
          storageFee: 0,
          agedFee: 0,
          grossMargin: 0,
          netCashFlow: 0,
          endInventory: 0
        };
      }

      const soldToday = Math.min(dailySales, currentTotalInventory);
      
      // FIFO Depletion: Sell from oldest inventory first
      currentBatches.sort((a, b) => b.age - a.age);
      let remainingToSell = soldToday;
      for (let batch of currentBatches) {
        if (remainingToSell <= 0) break;
        const sellFromBatch = Math.min(batch.quantity, remainingToSell);
        batch.quantity -= sellFromBatch;
        remainingToSell -= sellFromBatch;
      }
      
      currentBatches = currentBatches.filter(b => b.quantity > 0.001);
      currentTotalInventory = currentBatches.reduce((sum, b) => sum + b.quantity, 0);

      const baseStorageRate = (month >= 10 && month <= 12) ? 2.40 : 0.78;
      const utilRate = UTILIZATION_RATES[utilization];
      // Daily storage fee = (Inventory * Volume * MonthlyRate) / DaysInMonth
      const dailyStorageFee = (currentTotalInventory * volume * (baseStorageRate + utilRate)) / daysInMonth;

      let dailyAgedFee = 0;
      for (let batch of currentBatches) {
        const agedFeeRate = getAgedFeePerUnit(batch.age, volume);
        dailyAgedFee += (batch.quantity * agedFeeRate) / daysInMonth;
      }

      const dailyGrossMargin = soldToday * unitGrossMargin;
      const dailyNetCashFlow = dailyGrossMargin - dailyStorageFee - dailyAgedFee;

      const md = monthlyData[monthKey];
      md.sold += soldToday;
      md.storageFee += dailyStorageFee;
      md.agedFee += dailyAgedFee;
      md.grossMargin += dailyGrossMargin;
      md.netCashFlow += dailyNetCashFlow;
      md.endInventory = currentTotalInventory; // Updates daily, ends up as month-end inventory
      md.daysCounted += 1;

      totalNetCashFlow += dailyNetCashFlow;
      totalDays++;
      
      // Age the batches
      for (let batch of currentBatches) {
        batch.age += 1;
      }
      currentDate.setDate(currentDate.getDate() + 1);
    }

    let cumulative = 0;
    const results = Object.values(monthlyData).map((row: any) => {
      cumulative += row.netCashFlow;
      return {
        ...row,
        sold: Math.round(row.sold),
        endInventory: Math.round(row.endInventory),
        totalFees: row.storageFee + row.agedFee,
        cumulativeCashFlow: cumulative
      };
    });

    const endDateObj = new Date(startDate + 'T00:00:00');
    endDateObj.setDate(endDateObj.getDate() + totalDays);

    return {
      results,
      daysToClear: totalDays,
      cleared: currentTotalInventory <= 0.001,
      endDate: endDateObj.toISOString().split('T')[0],
      totalNetCashFlow,
      totalPrincipal,
      finalPnL: totalNetCashFlow - totalPrincipal,
      disposalLoss,
      liquidationLoss,
      unitGrossMargin,
      totalInventory
    };
  }, [
    unitCost, inboundFee, fbaFee, volume, weight,
    inventoryBatches, startDate, utilization,
    targetPrice, adPercent, dailySales
  ]);

  const { results, daysToClear, cleared, endDate, totalNetCashFlow, totalPrincipal, finalPnL, disposalLoss, liquidationLoss, unitGrossMargin, totalInventory } = simulation;
  const isWorseThanDisposal = finalPnL < disposalLoss;
  const isWorseThanLiquidation = finalPnL < liquidationLoss;

  const formatCurrency = (val: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(val);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200 p-4 md:p-8 font-sans selection:bg-blue-500/30">
      <div className="max-w-7xl mx-auto space-y-6">
        
        {/* Header */}
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-800/60">
          <div>
            <h1 className="text-2xl font-bold text-slate-50 tracking-tight">FBA 清仓测算与决策仪表盘</h1>
            <p className="text-sm text-slate-400 mt-1">动态库存消耗与盈亏模拟器</p>
          </div>
          <div className="flex flex-col sm:flex-row items-center gap-4">
            {isWorseThanDisposal && (
              <div className="flex items-center gap-2 bg-red-500/10 text-red-400 px-4 py-2 rounded-lg border border-red-500/20">
                <AlertTriangle className="w-5 h-5" />
                <span className="text-sm font-medium">警告：当前动销极差，卖货不如直接弃置！</span>
              </div>
            )}
            {user ? (
               <div className="text-sm flex items-center gap-2 bg-slate-800/50 px-3 py-1.5 rounded-lg border border-slate-700">
                 <div className="w-2 h-2 rounded-full bg-emerald-500"></div>
                 <span className="text-slate-300">{user.email}</span>
                 {user.email === 'greenerflagshipstore@gmail.com' && (
                   <>
                     <button onClick={() => setShowWhitelistModal(true)} className="text-blue-400 hover:text-blue-300 transition-colors ml-4 font-medium text-xs border border-blue-500/30 bg-blue-500/10 px-2 py-1 rounded">
                       白名单管理
                     </button>
                     <a href="https://console.firebase.google.com/project/magnetic-blade-479508-c5/firestore/databases/ai-studio-2e49efc1-7a52-43af-87e4-5c4d3bacc896/data/~2Fteam_asin_data" target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:text-emerald-300 transition-colors ml-2 font-medium text-xs border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 rounded">
                       查看云端数据库
                     </a>
                   </>
                 )}
                 <button onClick={handleLogout} className="text-blue-400 hover:text-blue-300 transition-colors ml-2 font-medium">退出</button>
               </div>
            ) : (
               <button onClick={() => setShowAuthModal(true)} className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-500 transition-colors text-white rounded-lg text-sm font-medium shadow w-full sm:w-auto">
                 <Database className="w-4 h-4" />
                 登录使用数据库
               </button>
            )}
          </div>
        </header>

        {user && !user.emailVerified && user.email !== 'greenerflagshipstore@gmail.com' && (
          <div className="mt-4 bg-orange-500/10 border border-orange-500/30 text-orange-400 px-4 py-3 rounded-lg text-sm flex items-center justify-between shadow-sm">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 flex-shrink-0" />
              <span><strong>您的邮箱还未验证。</strong>受安全规则限制，您此时无法读取或写入团队数据库。请前往邮箱完成验证后重新登录页面。</span>
            </div>
            <button onClick={async () => {
              try {
                await sendEmailVerification(user);
                alert('验证邮件已发送，请查收！若找不到，请检查垃圾邮件夹。');
              } catch(e:any) {
                alert('发送失败或发送过于频繁：' + e.message);
              }
            }} className="ml-4 px-3 py-1.5 bg-orange-500/20 hover:bg-orange-500/30 transition-colors rounded-md text-xs font-semibold whitespace-nowrap border border-orange-500/20">
              重发验证邮件
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          
          {/* Left Sidebar - Inputs */}
          <div className="lg:col-span-3 space-y-6">
            
            <Card className="p-5">
              <h2 className="text-sm font-semibold text-slate-100 mb-4 flex items-center gap-2">
                <TrendingDown className="w-4 h-4 text-blue-400" />
                清仓策略
              </h2>
              
              <FormGroup label="目标售价 ($)">
                <Input type="number" step="0.01" value={targetPrice} onChange={e => setTargetPrice(Number(e.target.value))} />
              </FormGroup>
              
              <FormGroup label="广告费+退货占比 (%)">
                <div className="flex items-center gap-3">
                  <input 
                    type="range" min="0" max="50" step="1" 
                    value={adPercent} onChange={e => setAdPercent(Number(e.target.value))}
                    className="flex-1 accent-blue-500"
                  />
                  <span className="text-sm font-mono w-12 text-right">{adPercent}%</span>
                </div>
              </FormGroup>

              <FormGroup label="预估日均销量 (units/day)" tooltip="关键变量：拖动以查看对仓储费的影响">
                <div className="flex items-center gap-3">
                  <input 
                    type="range" min="0" max="100" step="0.1" 
                    value={dailySales} onChange={e => setDailySales(Number(e.target.value))}
                    className="flex-1 accent-emerald-500"
                  />
                  <Input 
                    type="number" step="0.1" className="w-20 text-center font-mono" 
                    value={dailySales} onChange={e => setDailySales(Number(e.target.value))} 
                  />
                </div>
              </FormGroup>

              <div className="mt-4 p-3 bg-slate-950 rounded-lg border border-slate-800">
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-slate-400">单件销售毛利:</span>
                  <span className={cn("font-mono", unitGrossMargin > 0 ? "text-emerald-400" : "text-red-400")}>
                    {formatCurrency(unitGrossMargin)}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 leading-tight">
                  (售价 - 佣金 - 广告 - FBA尾程。不含仓储费)
                </div>
              </div>
            </Card>

            <Card className="p-5">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Package className="w-4 h-4 text-purple-400" />
                  库存现状 (FIFO 先进先出)
                </h2>
                <div className="text-xs bg-purple-500/10 text-purple-400 px-2 py-1 rounded border border-purple-500/20 font-medium">
                  总计: {totalInventory} 件
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4 mb-4">
                <FormGroup label="测算起始日期">
                  <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
                </FormGroup>
                <FormGroup label="仓储利用率">
                  <Select value={utilization} onChange={e => setUtilization(e.target.value)}>
                    {Object.keys(UTILIZATION_RATES).map(k => <option key={k} value={k}>{k} 周</option>)}
                  </Select>
                </FormGroup>
              </div>
              <div className="space-y-2">
                <label className="text-xs font-medium text-slate-400 block mb-2">各库龄段库存数量 (件)</label>
                {inventoryBatches.map((batch, index) => (
                  <div key={batch.id} className="flex items-center gap-3">
                    <div className="w-32 text-xs text-slate-300">{batch.label}</div>
                    <Input 
                      type="number" 
                      min="0"
                      className="flex-1 h-8 text-sm px-2" 
                      value={batch.quantity} 
                      onChange={e => {
                        const newBatches = [...inventoryBatches];
                        newBatches[index].quantity = Number(e.target.value);
                        setInventoryBatches(newBatches);
                      }} 
                    />
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-5">
              <h2 className="text-sm font-semibold text-slate-100 mb-4 flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-amber-400" />
                沉没成本与基础属性
              </h2>

              <div className="mb-6 p-4 bg-slate-950 rounded-lg border border-slate-800">
                <h3 className="text-xs font-semibold text-slate-300 mb-3 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-blue-400" />
                  表格自动同步 (支持多表匹配)
                </h3>
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">1. 属性表 (FBA/体积/重量)</label>
                      <div className="flex items-center gap-2">
                        <label className="flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 rounded-lg text-xs cursor-pointer transition-colors border border-slate-700">
                          <Upload className="w-3.5 h-3.5" />
                          {fileName ? '重新上传' : '选择文件'}
                          <input type="file" accept=".csv, .xlsx, .xls" className="hidden" onChange={handleFileUpload} />
                        </label>
                        {fileName && <span className="text-xs text-slate-400 truncate max-w-[100px]" title={fileName}>{fileName}</span>}
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">2. 成本表 (采购/头程)</label>
                      <div className="flex items-center gap-2">
                        <label className="flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 rounded-lg text-xs cursor-pointer transition-colors border border-slate-700">
                          <Upload className="w-3.5 h-3.5" />
                          {costFileName ? '重新上传' : '选择文件'}
                          <input type="file" accept=".csv, .xlsx, .xls" className="hidden" onChange={handleCostFileUpload} />
                        </label>
                        {costFileName && <span className="text-xs text-slate-400 truncate max-w-[100px]" title={costFileName}>{costFileName}</span>}
                      </div>
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs text-slate-500">3. 输入产品识别号 (ASIN) 自动同步</label>
                      <button 
                        onClick={handleSaveToDB}
                        disabled={!user || !asin.trim()}
                        className="flex items-center gap-1.5 text-xs bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 px-2.5 py-1 rounded border border-emerald-500/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Save className="w-3.5 h-3.5" />
                        写回云端数据库
                      </button>
                    </div>
                    <div className="flex items-center gap-3">
                      <Input 
                        type="text" 
                        placeholder="输入 ASIN (如 B0XXXXXX)" 
                        className="h-8 text-xs w-[200px]"
                        value={asin}
                        onChange={e => setAsin(e.target.value)}
                      />
                      <div className="flex items-center gap-4 text-xs flex-wrap">
                        <span className="flex items-center gap-1 text-slate-400">
                          <Database className="w-3 h-3" />
                          云端数据: 
                          {dbSyncStatus === 'loading' ? <span className="text-amber-400">加载中...</span> :
                           dbSyncStatus === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-500" title="已从数据库加载" /> : 
                           dbSyncStatus === 'not_found' ? <XCircle className="w-4 h-4 text-red-500" title="数据库无此ASIN" /> : '-'}
                        </span>
                        <span className="flex items-center gap-1 text-slate-400">
                          属性表: 
                          {syncStatus === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-500" title="同步成功" /> : 
                           syncStatus === 'not_found' ? <XCircle className="w-4 h-4 text-red-500" title="未找到" /> : '-'}
                        </span>
                        <span className="flex items-center gap-1 text-slate-400">
                          成本表: 
                          {costSyncStatus === 'success' ? <CheckCircle2 className="w-4 h-4 text-emerald-500" title="同步成功" /> : 
                           costSyncStatus === 'not_found' ? <XCircle className="w-4 h-4 text-red-500" title="未找到" /> : '-'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <FormGroup label="单件采购成本 ($)">
                  <Input type="number" step="0.1" value={unitCost} onChange={e => setUnitCost(Number(e.target.value))} />
                </FormGroup>
                <FormGroup label="单件头程 ($)">
                  <Input type="number" step="0.1" value={inboundFee} onChange={e => setInboundFee(Number(e.target.value))} />
                </FormGroup>
                <FormGroup label="单件FBA尾程 ($)">
                  <Input type="number" step="0.1" value={fbaFee} onChange={e => setFbaFee(Number(e.target.value))} />
                </FormGroup>
                <FormGroup label="单件体积 (cu.ft)">
                  <Input type="number" step="0.01" value={volume} onChange={e => setVolume(Number(e.target.value))} />
                </FormGroup>
                <FormGroup label="单件发货重量 (lbs)">
                  <Input type="number" step="0.1" value={weight} onChange={e => setWeight(Number(e.target.value))} />
                </FormGroup>
              </div>
            </Card>

          </div>

          {/* Right Content - Outputs */}
          <div className="lg:col-span-9 space-y-6">
            
            {/* Executive Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
              <StatCard 
                title="预计清空时间" 
                value={!cleared ? "> 3 年" : `${daysToClear} 天`} 
                subtext={!cleared ? "销量过低，无法在3年内清空" : `预计售罄日: ${endDate}`}
                icon={Clock} 
              />
              <StatCard 
                title="预计回收总资金" 
                value={formatCurrency(totalNetCashFlow)} 
                subtext="总毛利减去所有仓储与超龄费用"
                icon={DollarSign}
                valueColor={totalNetCashFlow >= 0 ? "text-emerald-400" : "text-red-400"}
              />
              <StatCard 
                title="最终盈亏 (降价清仓)" 
                value={formatCurrency(finalPnL)} 
                subtext={`整批货本金总额: ${formatCurrency(totalPrincipal)}`}
                icon={TrendingDown}
                valueColor={finalPnL >= 0 ? "text-emerald-400" : (isWorseThanDisposal && isWorseThanLiquidation ? "text-red-500" : "text-amber-400")}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
              <StatCard 
                title="Plan B1: 一键弃置盈亏" 
                value={formatCurrency(disposalLoss)} 
                subtext={`单件弃置费: ${formatCurrency(getDisposalFee(weight))} | 无任何收益`}
                icon={Package}
                valueColor="text-slate-300"
              />
              <StatCard 
                title="Plan B2: 批量清货盈亏" 
                value={formatCurrency(liquidationLoss)} 
                subtext={`单件处理费: ${formatCurrency(getLiquidationProcessingFee(weight))} | 佣金: 15%`}
                icon={Package}
                valueColor="text-slate-300"
              />
            </div>

            {/* Charts */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              
              <Card className="p-5 h-[400px] flex flex-col">
                <h3 className="text-sm font-semibold text-slate-100 mb-4">库存消耗与仓储费趋势</h3>
                <div className="flex-1 min-h-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={results} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                      <XAxis dataKey="month" stroke="#475569" fontSize={12} tickLine={false} axisLine={false} />
                      <YAxis yAxisId="left" stroke="#475569" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}u`} />
                      <YAxis yAxisId="right" orientation="right" stroke="#475569" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(v) => `$${v}`} />
                      <Tooltip 
                        contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b', borderRadius: '8px', fontSize: '12px' }}
                        itemStyle={{ color: '#e2e8f0' }}
                        formatter={(value: number, name: string) => [name === 'endInventory' ? `${value} 件` : formatCurrency(value), name === 'endInventory' ? '月底剩余库存量' : '当月各项总仓储费']}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />
                      <Area yAxisId="left" type="monotone" dataKey="endInventory" name="月底剩余库存量" fill="#3b82f6" stroke="#2563eb" fillOpacity={0.2} />
                      <Bar yAxisId="right" dataKey="totalFees" name="当月各项总仓储费" fill="#f59e0b" radius={[4, 4, 0, 0]} maxBarSize={40} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </Card>

              <Card className="p-5 h-[400px] flex flex-col">
                <h3 className="text-sm font-semibold text-slate-100 mb-4">累积现金流</h3>
                <div className="flex-1 min-h-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={results} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                      <defs>
                        <linearGradient id="colorCash" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.3}/>
                          <stop offset="95%" stopColor="#ef4444" stopOpacity={0.3}/>
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                      <XAxis dataKey="month" stroke="#475569" fontSize={12} tickLine={false} axisLine={false} />
                      <YAxis stroke="#475569" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(v) => `$${v}`} />
                      <Tooltip 
                        contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b', borderRadius: '8px', fontSize: '12px' }}
                        formatter={(value: number) => [formatCurrency(value), '累积现金流']}
                      />
                      <ReferenceLine y={0} stroke="#475569" strokeDasharray="3 3" />
                      <Area 
                        type="monotone" 
                        dataKey="cumulativeCashFlow" 
                        stroke="#10b981" 
                        fill="url(#colorCash)" 
                        strokeWidth={2}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </Card>

            </div>

            {/* Detailed Table */}
            <Card className="p-5 overflow-x-auto">
              <h3 className="text-sm font-semibold text-slate-100 mb-4">月度明细表 (按自然月精确统计)</h3>
              <table className="w-full text-sm text-left text-slate-400">
                <thead className="text-xs text-slate-500 uppercase bg-slate-950/50 border-b border-slate-800">
                  <tr>
                    <th className="px-4 py-3 font-medium">年月</th>
                    <th className="px-4 py-3 font-medium">统计天数</th>
                    <th className="px-4 py-3 font-medium text-right">售出数量</th>
                    <th className="px-4 py-3 font-medium text-right">月底剩余</th>
                    <th className="px-4 py-3 font-medium text-right">基础仓储费</th>
                    <th className="px-4 py-3 font-medium text-right">超龄附加费</th>
                    <th className="px-4 py-3 font-medium text-right">净现金流</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((row, i) => (
                    <tr key={i} className="border-b border-slate-800/50 hover:bg-slate-800/20 transition-colors">
                      <td className="px-4 py-3 font-medium text-slate-300">{row.month}</td>
                      <td className="px-4 py-3">{row.daysCounted} 天</td>
                      <td className="px-4 py-3 text-right">{row.sold}</td>
                      <td className="px-4 py-3 text-right">{row.endInventory}</td>
                      <td className="px-4 py-3 text-right text-amber-400/80">{formatCurrency(row.storageFee)}</td>
                      <td className="px-4 py-3 text-right text-orange-400/80">{formatCurrency(row.agedFee)}</td>
                      <td className={cn("px-4 py-3 text-right font-medium", row.netCashFlow >= 0 ? "text-emerald-400" : "text-red-400")}>
                        {formatCurrency(row.netCashFlow)}
                      </td>
                    </tr>
                  ))}
                  {results.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">暂无数据。请调整销量 &gt; 0。</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Card>

          </div>
        </div>
      </div>

      {/* Auth Modal */}
      {showAuthModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 w-full max-w-sm shadow-2xl relative">
            <button onClick={() => setShowAuthModal(false)} className="absolute top-4 right-4 text-slate-400 hover:text-white">
              <XCircle className="w-5 h-5" />
            </button>
            <h2 className="text-xl font-semibold mb-6">{authMode === 'login' ? '登录' : '注册并登录'}</h2>
            
            <form onSubmit={handleEmailSubmit} className="space-y-4">
              {authError && <div className="text-xs text-red-400 bg-red-400/10 p-2 rounded leading-tight">{authError}</div>}
              
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-slate-300">邮箱</label>
                <input
                  type="email"
                  required
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 text-slate-200"
                />
              </div>
              
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-slate-300">密码</label>
                <input
                  type="password"
                  required
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 text-slate-200"
                  minLength={6}
                />
              </div>
              
              <button
                type="submit"
                disabled={isAuthenticating}
                className="w-full py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 transition-colors text-white rounded-lg text-sm font-medium shadow"
              >
                {isAuthenticating ? '处理中...' : (authMode === 'login' ? '使用邮箱登录' : '注册并在当前使用')}
              </button>
              
              <div className="text-center mt-4">
                <button
                  type="button"
                  onClick={() => { setAuthMode(authMode === 'login' ? 'signup' : 'login'); setAuthError(''); }}
                  className="text-xs text-blue-400 hover:text-blue-300 transition-colors"
                >
                  {authMode === 'login' ? '没有账号？点击注册' : '已有账号？点击登录'}
                </button>
              </div>
            </form>

            <div className="relative mt-6 mb-4">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-700"></div>
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-slate-900 px-2 text-slate-400">或者使用第三方</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleGoogleLogin}
              className="w-full flex justify-center items-center gap-2 py-2 border border-slate-700 hover:bg-slate-800 transition-colors rounded-lg text-sm font-medium shadow bg-slate-900"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Google 帐号登录
            </button>
          </div>
        </div>
      )}

      {/* Whitelist Modal */}
      {showWhitelistModal && user?.email === 'greenerflagshipstore@gmail.com' && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 w-full max-w-sm shadow-2xl relative">
            <button onClick={() => setShowWhitelistModal(false)} className="absolute top-4 right-4 text-slate-400 hover:text-white">
              <XCircle className="w-5 h-5" />
            </button>
            <h2 className="text-xl font-semibold mb-6 text-slate-50">白名单管理</h2>
            
            <form onSubmit={handleAddWhitelist} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-slate-300">添加团队成员邮箱到白名单</label>
                <input
                  type="email"
                  required
                  placeholder="例如 member@gmail.com"
                  value={whitelistEmailInput}
                  onChange={(e) => setWhitelistEmailInput(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 text-slate-200"
                />
              </div>
              
              <button
                type="submit"
                disabled={isAddingWhitelist || !whitelistEmailInput}
                className="w-full py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 transition-colors text-white rounded-lg text-sm font-medium shadow"
              >
                {isAddingWhitelist ? '正在添加...' : '确认添加'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
