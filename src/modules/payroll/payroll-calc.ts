export interface PtSlab {
  from: number;
  to: number | null;
  monthly: number;
  monthOverrides?: Record<string, number>;
}

export interface TaxSlab {
  from: number;
  to: number | null;
  ratePct: number;
}

export interface RebateRule {
  maxTaxableIncome: number;
  maxRebate: number;
}

export interface StatutorySettingsData {
  financialYear: string;
  pfEmployeePct: number;
  pfEmployerEpfPct: number;
  pfEmployerEpsPct: number;
  pfWageCeiling: number;
  epsWageCeiling: number;
  pfOnActualBasic: boolean;
  esiEmployeePct: number;
  esiEmployerPct: number;
  esiGrossLimit: number;
  ptState: string;
  ptSlabs: PtSlab[];
  tdsNewSlabs: TaxSlab[];
  tdsOldSlabs: TaxSlab[];
  standardDeductionNew: number;
  standardDeductionOld: number;
  cessPct: number;
  rebateRules: { NEW?: RebateRule; OLD?: RebateRule };
}

export function getFinancialYearForMonth(month: number, year: number): string {
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endShort}`;
}

export function getRemainingMonthsInFY(month: number): number {
  // Apr (4) -> 12 months remaining (incl Apr), ..., Mar (3) -> 1 month remaining
  return month >= 4 ? 16 - month : 4 - month;
}

export function getDaysInMonth(month: number, year: number): number {
  return new Date(year, month, 0).getDate();
}

export function defaultStatutorySettings(financialYear: string): StatutorySettingsData {
  return {
    financialYear,
    pfEmployeePct: 12,
    pfEmployerEpfPct: 3.67,
    pfEmployerEpsPct: 8.33,
    pfWageCeiling: 15000,
    epsWageCeiling: 15000,
    pfOnActualBasic: false,
    esiEmployeePct: 0.75,
    esiEmployerPct: 3.25,
    esiGrossLimit: 21000,
    ptState: 'TELANGANA',
    ptSlabs: [
      { from: 0, to: 15000, monthly: 0 },
      { from: 15001, to: 20000, monthly: 150 },
      { from: 20001, to: null, monthly: 200 },
    ],
    tdsNewSlabs: [
      { from: 0, to: 400000, ratePct: 0 },
      { from: 400001, to: 800000, ratePct: 5 },
      { from: 800001, to: 1200000, ratePct: 10 },
      { from: 1200001, to: 1600000, ratePct: 15 },
      { from: 1600001, to: 2000000, ratePct: 20 },
      { from: 2000001, to: 2400000, ratePct: 25 },
      { from: 2400001, to: null, ratePct: 30 },
    ],
    tdsOldSlabs: [
      { from: 0, to: 250000, ratePct: 0 },
      { from: 250001, to: 500000, ratePct: 5 },
      { from: 500001, to: 1000000, ratePct: 20 },
      { from: 1000001, to: null, ratePct: 30 },
    ],
    standardDeductionNew: 75000,
    standardDeductionOld: 50000,
    cessPct: 4,
    rebateRules: {
      NEW: { maxTaxableIncome: 1200000, maxRebate: 60000 },
      OLD: { maxTaxableIncome: 500000, maxRebate: 12500 },
    },
  };
}

export function calculateSlabTax(taxableIncome: number, slabs: TaxSlab[]): number {
  if (taxableIncome <= 0) return 0;
  let tax = 0;
  for (const s of slabs) {
    const lower = Math.max(0, s.from > 0 ? s.from - 1 : 0);
    const upper = s.to === null || s.to === undefined ? Infinity : s.to;
    if (taxableIncome > lower) {
      const taxableSlice = Math.min(taxableIncome, upper) - lower;
      tax += (taxableSlice * s.ratePct) / 100;
    }
  }
  return Math.max(0, tax);
}

export interface CalcPayslipInput {
  month: number;
  year: number;
  baseBasic: number;
  baseHra: number;
  baseAllowances: number;
  structureDeductions: number;
  lopDays: number;
  pfApplicable: boolean;
  esiApplicable: boolean;
  esiCoveredInPeriod?: boolean;
  taxRegime: 'NEW' | 'OLD';
  declarationItems?: Record<string, number>;
  ytdGross: number;
  ytdTdsDeducted: number;
  settings: StatutorySettingsData;
  extraComponents?: Array<{
    code: string;
    name: string;
    type: string;
    calculationType: string;
    defaultAmount: number;
    percentageOf?: string | null;
  }>;
}

export interface PayslipLineItem {
  code: string;
  label: string;
  type: 'EARNING' | 'DEDUCTION' | 'EMPLOYER';
  amount: number;
}

export interface CalcPayslipOutput {
  basicSalary: number;
  hra: number;
  allowances: number;
  grossEarnings: number;
  pfWage: number;
  pfEmployee: number;
  pfEmployerEpf: number;
  pfEmployerEps: number;
  esiEmployee: number;
  esiEmployer: number;
  professionalTax: number;
  tdsMonthly: number;
  totalDeductions: number;
  netSalary: number;
  lopDays: number;
  lines: PayslipLineItem[];
}

export function calculateStatutoryPayslip(input: CalcPayslipInput): CalcPayslipOutput {
  const daysInMonth = getDaysInMonth(input.month, input.year);
  const lopDays = Math.min(daysInMonth, Math.max(0, Number(input.lopDays) || 0));
  const payRatio = daysInMonth > 0 ? (daysInMonth - lopDays) / daysInMonth : 1;

  const basicSalary = Math.round(input.baseBasic * payRatio);
  let hra = Math.round(input.baseHra * payRatio);
  let allowances = Math.round(input.baseAllowances * payRatio);

  const lines: PayslipLineItem[] = [
    { code: 'BASIC', label: 'Basic Salary', type: 'EARNING', amount: basicSalary },
  ];
  if (hra > 0) lines.push({ code: 'HRA', label: 'House Rent Allowance', type: 'EARNING', amount: hra });
  if (allowances > 0) lines.push({ code: 'ALLOW', label: 'Allowances', type: 'EARNING', amount: allowances });

  let extraComponentDeductions = 0;
  const extraDeductionLines: PayslipLineItem[] = [];
  const STATUTORY_CODES = new Set(['PF', 'EPF', 'PF_EE', 'ESI', 'ESI_EE', 'PT', 'PROF_TAX', 'PROFESSIONAL_TAX', 'TDS', 'INCOME_TAX']);
  for (const comp of input.extraComponents || []) {
    const code = String(comp.code || '').trim().toUpperCase();
    const labelLower = String(comp.name || '').trim().toLowerCase();
    if (!code || code === 'BASIC') continue;
    if (code === 'HRA' && hra > 0) continue;

    const isPct = String(comp.calculationType || '').toLowerCase().includes('percent');
    const rawAmt = Number(comp.defaultAmount) || 0;
    if (rawAmt <= 0) continue;

    const isEarning = String(comp.type || '').toLowerCase() === 'earning';
    // When structure already includes allowances (baseAllowances > 0), do not double-count global earning components.
    if (isEarning && input.baseAllowances > 0) continue;
    // Statutory deductions (PF, ESI, PT, TDS) are computed once by the statutory engine below.
    if (
      !isEarning &&
      (STATUTORY_CODES.has(code) ||
        labelLower.includes('provident fund') ||
        labelLower.includes('professional tax') ||
        labelLower === 'esi' ||
        labelLower.includes('tds'))
    ) {
      continue;
    }

    const baseForPct =
      String(comp.percentageOf || '').toUpperCase() === 'GROSS'
        ? input.baseBasic + input.baseHra + input.baseAllowances
        : input.baseBasic;
    const computed = isPct ? Math.round((baseForPct * rawAmt) / 100) : Math.round(rawAmt);
    const amount = isEarning ? Math.round(computed * payRatio) : computed;
    if (amount <= 0) continue;

    if (isEarning) {
      if (code === 'HRA') {
        hra += amount;
      } else {
        allowances += amount;
      }
      lines.push({ code, label: comp.name || code, type: 'EARNING', amount });
    } else {
      extraComponentDeductions += amount;
      extraDeductionLines.push({ code, label: comp.name || code, type: 'DEDUCTION', amount });
    }
  }

  const grossEarnings = basicSalary + hra + allowances;

  // 1. Provident Fund (PF)
  let pfWage = 0;
  let pfEmployee = 0;
  let pfEmployerEpf = 0;
  let pfEmployerEps = 0;
  if (input.pfApplicable && basicSalary > 0) {
    pfWage = input.settings.pfOnActualBasic
      ? basicSalary
      : Math.min(basicSalary, input.settings.pfWageCeiling);
    pfEmployee = Math.round((pfWage * input.settings.pfEmployeePct) / 100);
    const epsWage = Math.min(pfWage, input.settings.epsWageCeiling || 15000);
    pfEmployerEps = Math.round((epsWage * input.settings.pfEmployerEpsPct) / 100);
    const totalEmployerPf = Math.round(
      (pfWage * (input.settings.pfEmployerEpfPct + input.settings.pfEmployerEpsPct)) / 100,
    );
    pfEmployerEpf = Math.max(0, totalEmployerPf - pfEmployerEps);

    lines.push({ code: 'PF_WAGE', label: 'PF Wages', type: 'EMPLOYER', amount: pfWage });
    if (pfEmployee > 0) {
      lines.push({ code: 'PF_EE', label: 'Provident Fund (Employee)', type: 'DEDUCTION', amount: pfEmployee });
    }
    if (pfEmployerEpf > 0) {
      lines.push({ code: 'PF_ER_EPF', label: 'Employer EPF Contribution', type: 'EMPLOYER', amount: pfEmployerEpf });
    }
    if (pfEmployerEps > 0) {
      lines.push({ code: 'PF_ER_EPS', label: 'Employer EPS Contribution', type: 'EMPLOYER', amount: pfEmployerEps });
    }
  }

  // 2. ESI: apply only when gross <= ESI limit (₹21,000 default)
  let esiEmployee = 0;
  let esiEmployer = 0;
  const esiEligible = input.esiApplicable && grossEarnings > 0 && grossEarnings <= input.settings.esiGrossLimit;
  if (esiEligible) {
    esiEmployee = Math.ceil((grossEarnings * input.settings.esiEmployeePct) / 100);
    esiEmployer = Math.ceil((grossEarnings * input.settings.esiEmployerPct) / 100);
    if (esiEmployee > 0) {
      lines.push({ code: 'ESI_EE', label: 'ESI (Employee)', type: 'DEDUCTION', amount: esiEmployee });
    }
    if (esiEmployer > 0) {
      lines.push({ code: 'ESI_ER', label: 'ESI (Employer)', type: 'EMPLOYER', amount: esiEmployer });
    }
  }

  // 3. Professional Tax (PT)
  let professionalTax = 0;
  for (const slab of input.settings.ptSlabs || []) {
    const upper = slab.to === null || slab.to === undefined ? Infinity : slab.to;
    if (grossEarnings >= slab.from && grossEarnings <= upper) {
      const override = slab.monthOverrides?.[String(input.month)];
      professionalTax = override !== undefined ? Number(override) : Number(slab.monthly || 0);
      break;
    }
  }
  if (professionalTax > 0) {
    lines.push({ code: 'PT', label: 'Professional Tax', type: 'DEDUCTION', amount: professionalTax });
  }

  // 4. TDS (Projected annual taxable income)
  const remainingMonths = getRemainingMonthsInFY(input.month);
  const projectedAnnualGross = input.ytdGross + grossEarnings * remainingMonths;
  const regime = input.taxRegime === 'OLD' ? 'OLD' : 'NEW';
  const stdDed = regime === 'OLD' ? input.settings.standardDeductionOld : input.settings.standardDeductionNew;

  let oldExemptions = 0;
  if (regime === 'OLD') {
    // Deduct projected annual PT under old regime (Section 16(iii))
    oldExemptions += professionalTax * 12;
    if (input.declarationItems) {
      const d = input.declarationItems;
      oldExemptions += Math.min(150000, Number(d.sec80C || 0));
      oldExemptions += Math.min(75000, Number(d.sec80D || 0));
      oldExemptions += Math.max(0, Number(d.hra || 0));
      oldExemptions += Math.min(50000, Number(d.nps80CCD || 0));
      oldExemptions += Math.min(200000, Number(d.homeLoan24B || 0));
      oldExemptions += Math.max(0, Number(d.other || 0));
    }
  }

  const taxableIncome = Math.max(0, projectedAnnualGross - stdDed - oldExemptions);
  const slabs = regime === 'OLD' ? input.settings.tdsOldSlabs : input.settings.tdsNewSlabs;
  let baseTax = calculateSlabTax(taxableIncome, slabs);

  const rebate = input.settings.rebateRules?.[regime];
  if (rebate && taxableIncome <= rebate.maxTaxableIncome) {
    baseTax = Math.max(0, baseTax - rebate.maxRebate);
  } else if (rebate && regime === 'NEW' && taxableIncome > rebate.maxTaxableIncome) {
    // Section 87A marginal relief: tax cannot exceed excess income over rebate threshold
    const excessIncome = taxableIncome - rebate.maxTaxableIncome;
    if (baseTax > excessIncome) {
      baseTax = excessIncome;
    }
  }

  // Surcharge above ₹50L
  let surchargeRate = 0;
  if (taxableIncome > 20000000) surchargeRate = 0.25;
  else if (taxableIncome > 10000000) surchargeRate = 0.15;
  else if (taxableIncome > 5000000) surchargeRate = 0.10;
  const taxPlusSurcharge = baseTax * (1 + surchargeRate);

  const annualTaxWithCess = Math.round(taxPlusSurcharge * (1 + (input.settings.cessPct || 0) / 100));
  const remainingTax = Math.max(0, annualTaxWithCess - input.ytdTdsDeducted);
  const tdsMonthly = remainingMonths > 0 ? Math.round(remainingTax / remainingMonths) : 0;

  if (tdsMonthly > 0) {
    lines.push({ code: 'TDS', label: `Income Tax (TDS - ${regime})`, type: 'DEDUCTION', amount: tdsMonthly });
  }

  if (input.structureDeductions > 0) {
    lines.push({ code: 'OTHER_DED', label: 'Other Structure Deductions', type: 'DEDUCTION', amount: input.structureDeductions });
  }
  for (const dl of extraDeductionLines) {
    lines.push(dl);
  }

  const totalDeductions =
    pfEmployee + esiEmployee + professionalTax + tdsMonthly + input.structureDeductions + extraComponentDeductions;
  const netSalary = Math.max(0, grossEarnings - totalDeductions);

  return {
    basicSalary,
    hra,
    allowances,
    grossEarnings,
    pfWage,
    pfEmployee,
    pfEmployerEpf,
    pfEmployerEps,
    esiEmployee,
    esiEmployer,
    professionalTax,
    tdsMonthly,
    totalDeductions,
    netSalary,
    lopDays,
    lines,
  };
}
