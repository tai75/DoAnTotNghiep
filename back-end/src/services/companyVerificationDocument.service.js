const multer = require('multer');
const ApiError = require('../utils/apiError');
const { safeDownloadName, setPrivateFileHeaders } = require('../storage/httpHeaders');
const { validPdf } = require('../storage/fileValidation');

const maxLicenseSize = 5 * 1024 * 1024;
const limits = { files: 1, fields: 6, fileSize: maxLicenseSize + 1, fieldSize: 1024 };
const readFile = multer({ storage: multer.memoryStorage(), limits }).single('license');

const requestSummary = {
  id: true, status: true, taxCode: true, licenseFileName: true, rejectionReason: true, reviewNote: true,
  submittedAt: true, reviewedAt: true, companyVersion: true
};
const requestDetails = {
  ...requestSummary, companyId: true, submittedByUserId: true, reviewedByUserId: true, companyName: true,
  website: true, address: true, industry: true, description: true, requestKey: true, createdAt: true, updatedAt: true
};

function hasValidLicensePdf(fileName, bytes) {
  return Boolean(fileName && bytes && bytes.length <= maxLicenseSize
    && /^[^\s].*\.pdf$/iu.test(fileName) && validPdf(Buffer.from(bytes)));
}

function parseLicense(req, res, next) {
  readFile(req, res, (error) => {
    if (error?.code === 'LIMIT_FILE_SIZE') return next(new ApiError(413, 'Giấy phép vượt quá 5 MB'));
    if (error) return next(new ApiError(400, 'Chỉ gửi một tệp giấy phép PDF hợp lệ'));
    if (!req.file) return next();
    if (req.file.size > maxLicenseSize) return next(new ApiError(413, 'Giấy phép vượt quá 5 MB'));

    let fileName = req.file.originalname;
    // Multipart filenames may reach Multer as raw UTF-8 bytes decoded as Latin-1.
    if (/^[\x00-\xFF]+$/u.test(fileName)) {
      try { fileName = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(fileName, 'latin1')); }
      catch { /* Keep an already decoded name. */ }
    }
    fileName = fileName.trim();
    if (req.file.mimetype !== 'application/pdf' || !hasValidLicensePdf(fileName, req.file.buffer)) {
      return next(new ApiError(400, 'Giấy phép phải là tệp PDF hợp lệ'));
    }
    req.licenseFileName = safeDownloadName(fileName, 'giay-phep-kinh-doanh', '.pdf');
    return next();
  });
}

async function sendLicense(prisma, where, res) {
  res.set('Cache-Control', 'private, no-store');
  const document = await prisma.companyVerificationRequest.findFirst({
    where: { ...where, licenseFileName: { not: null } },
    select: { licenseFileName: true, licensePdf: true }
  });
  if (!document?.licensePdf?.length) throw new ApiError(404, 'Không tìm thấy giấy phép kinh doanh');
  setPrivateFileHeaders(res, 'application/pdf', document.licenseFileName);
  res.send(Buffer.from(document.licensePdf));
}

module.exports = { parseLicense, hasValidLicensePdf, requestSummary, requestDetails, sendLicense };
