const Admin = require('../models/Admin');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { sendPasswordResetOtp } = require('../config/email');

const hashValue = (value) => {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
};

const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d'
  });
};

// @desc    Login Admin
// @route   POST /api/admin/login
// @access  Public
const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide email and password'
      });
    }

    const admin = await Admin.findOne({ email });

    if (!admin || !(await admin.comparePassword(password))) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password'
      });
    }

    if (!admin.isActive) {
      return res.status(401).json({
        success: false,
        message: 'Account is deactivated'
      });
    }

    admin.lastLogin = new Date();
    await admin.save();

    const token = generateToken(admin._id);

    // ✅ Cookie bhi set karo (local dev ke liye)
    res.cookie('token', token, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/',
    });

    res.status(200).json({
      success: true,
      message: 'Login successful',
      token, // ✅ Token frontend ko bhi bhejo
      data: {
        id: admin._id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
        profileImage: admin.profileImage
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// @desc    Logout Admin
// @route   POST /api/admin/logout
// @access  Private
const logout = async (req, res) => {
  res.cookie('token', '', {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    expires: new Date(0),
    path: '/',
  });
  res.json({
    success: true,
    message: 'Logged out successfully'
  });
};

// @desc    Get Admin Profile
// @route   GET /api/admin/me
// @access  Private
const getMe = async (req, res) => {
  res.json({
    success: true,
    data: {
      id: req.admin._id,
      name: req.admin.name,
      email: req.admin.email,
      role: req.admin.role,
      profileImage: req.admin.profileImage,
      lastLogin: req.admin.lastLogin
    }
  });
};

// @desc    Update Admin Profile
// @route   PUT /api/admin/profile
// @access  Private
const updateProfile = async (req, res) => {
  try {
    const admin = await Admin.findById(req.admin._id);

    if (!admin) {
      return res.status(404).json({ success: false, message: 'Admin not found' });
    }

    const { name, email, profileImage, currentPassword, newPassword } = req.body;

    if (name) admin.name = name;
    if (email) admin.email = email;
    if (profileImage !== undefined) admin.profileImage = profileImage;

    if (newPassword) {
      if (!currentPassword) {
        return res.status(400).json({
          success: false,
          message: 'Current password is required'
        });
      }

      const isMatch = await admin.comparePassword(currentPassword);
      if (!isMatch) {
        return res.status(401).json({
          success: false,
          message: 'Current password is incorrect'
        });
      }

      admin.password = newPassword;
    }

    await admin.save();

    res.json({
      success: true,
      message: 'Profile updated successfully',
      data: {
        id: admin._id,
        name: admin.name,
        email: admin.email,
        profileImage: admin.profileImage,
        role: admin.role
      }
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// @desc    Request Password Reset OTP (only for registered admin email in DB)
// @route   POST /api/admin/forgot-password
// @access  Public
const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email || !email.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide your admin email address'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const admin = await Admin.findOne({ email: normalizedEmail });

    if (!admin) {
      return res.status(404).json({
        success: false,
        message: 'This email is not registered as an admin email'
      });
    }

    if (!admin.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Admin account is deactivated'
      });
    }

    // Generate cryptographically secure 6-digit OTP
    const otp = crypto.randomInt(100000, 1000000).toString();

    admin.resetPasswordOtp = hashValue(otp);
    admin.resetPasswordOtpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
    admin.resetPasswordOtpAttempts = 0;
    admin.resetPasswordVerifiedToken = null;
    admin.resetPasswordVerifiedExpires = null;
    await admin.save();

    try {
      // Strictly send OTP only to the verified admin email stored in DB
      await sendPasswordResetOtp(admin.email, admin.name, otp);
    } catch (emailError) {
      admin.resetPasswordOtp = null;
      admin.resetPasswordOtpExpires = null;
      admin.resetPasswordOtpAttempts = 0;
      await admin.save();

      console.error('❌ Failed to send password reset OTP email:', emailError.message);
      return res.status(500).json({
        success: false,
        message: 'Failed to send OTP email. Please check email configuration and try again.'
      });
    }

    res.status(200).json({
      success: true,
      message: `OTP has been sent to ${admin.email}`
    });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to process forgot password request'
    });
  }
};

// @desc    Verify Password Reset OTP
// @route   POST /api/admin/verify-reset-otp
// @access  Public
const verifyResetOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both email and OTP'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const cleanOtp = String(otp).trim();

    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({
        success: false,
        message: 'OTP must be a valid 6-digit number'
      });
    }

    const admin = await Admin.findOne({ email: normalizedEmail });

    if (!admin || !admin.resetPasswordOtp || !admin.resetPasswordOtpExpires) {
      return res.status(400).json({
        success: false,
        message: 'No active OTP found. Please request a new OTP.'
      });
    }

    if (admin.resetPasswordOtpExpires < new Date()) {
      admin.resetPasswordOtp = null;
      admin.resetPasswordOtpExpires = null;
      admin.resetPasswordOtpAttempts = 0;
      await admin.save();

      return res.status(400).json({
        success: false,
        message: 'OTP has expired. Please request a new OTP.'
      });
    }

    if (admin.resetPasswordOtpAttempts >= 5) {
      admin.resetPasswordOtp = null;
      admin.resetPasswordOtpExpires = null;
      admin.resetPasswordOtpAttempts = 0;
      await admin.save();

      return res.status(429).json({
        success: false,
        message: 'Too many invalid OTP attempts. Please request a new OTP.'
      });
    }

    const hashedInputOtp = hashValue(cleanOtp);
    const isMatch = crypto.timingSafeEqual(
      Buffer.from(hashedInputOtp, 'hex'),
      Buffer.from(admin.resetPasswordOtp, 'hex')
    );

    if (!isMatch) {
      admin.resetPasswordOtpAttempts += 1;
      await admin.save();

      const remaining = Math.max(0, 5 - admin.resetPasswordOtpAttempts);
      return res.status(400).json({
        success: false,
        message: remaining > 0
          ? `Invalid OTP. ${remaining} attempt(s) remaining.`
          : 'Invalid OTP. Maximum attempts reached, please request a new OTP.'
      });
    }

    // OTP verified — issue short-lived reset token
    const resetToken = crypto.randomBytes(32).toString('hex');
    admin.resetPasswordVerifiedToken = hashValue(resetToken);
    admin.resetPasswordVerifiedExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
    admin.resetPasswordOtp = null;
    admin.resetPasswordOtpExpires = null;
    admin.resetPasswordOtpAttempts = 0;
    await admin.save();

    res.status(200).json({
      success: true,
      message: 'OTP verified successfully. You can now set a new password.',
      resetToken
    });
  } catch (error) {
    console.error('Verify OTP error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to verify OTP'
    });
  }
};

// @desc    Reset Admin Password after OTP Verification
// @route   POST /api/admin/reset-password
// @access  Public
const resetPassword = async (req, res) => {
  try {
    const { email, resetToken, newPassword, confirmPassword } = req.body;

    if (!email || !resetToken || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Email, reset token, and new password are required'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long'
      });
    }

    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      return res.status(400).json({
        success: false,
        message: 'Passwords do not match'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const hashedToken = hashValue(resetToken);

    const admin = await Admin.findOne({
      email: normalizedEmail,
      resetPasswordVerifiedToken: hashedToken,
      resetPasswordVerifiedExpires: { $gt: new Date() }
    });

    if (!admin) {
      return res.status(400).json({
        success: false,
        message: 'Password reset session is invalid or expired. Please request a new OTP.'
      });
    }

    // Pre-save hook on Admin schema will automatically hash the password with bcrypt
    admin.password = newPassword;
    admin.resetPasswordOtp = null;
    admin.resetPasswordOtpExpires = null;
    admin.resetPasswordOtpAttempts = 0;
    admin.resetPasswordVerifiedToken = null;
    admin.resetPasswordVerifiedExpires = null;
    await admin.save();

    res.status(200).json({
      success: true,
      message: 'Password changed successfully! You can now sign in with your new password.'
    });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to reset password'
    });
  }
};

module.exports = {
  login,
  logout,
  getMe,
  updateProfile,
  forgotPassword,
  verifyResetOtp,
  resetPassword
};