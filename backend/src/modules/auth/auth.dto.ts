import { Equals, IsBoolean, IsEmail, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';

export class RegisterDto {
  @IsString() @Length(2, 100) name: string;
  @IsString() @Length(10, 20) mobile: string;
  /** Required: the account is activated by an emailed code. */
  @IsEmail() @MaxLength(200) email: string;
  @IsString() @Length(8, 128) password: string;
  @IsOptional() @IsUUID() organizationId?: string;
  @IsOptional() @IsUUID() eventId?: string;
  @IsOptional() @IsString() @MaxLength(500) message?: string;
}

export class LoginDto {
  @IsString() @Length(3, 200) identifier: string;
  @IsString() @Length(1, 128) password: string;
  /** The mobile app asks for a refresh token so the person stays signed in. */
  @IsOptional() @IsBoolean() keepSignedIn?: boolean;
}

export class RefreshTokenDto {
  @IsString() @Length(20, 200) refreshToken: string;
}

/** Deleting your own account: the password, and the word DELETE typed out. */
export class DeleteAccountDto {
  @IsString() @Length(1, 128) password: string;
  @Equals('DELETE', { message: 'Type DELETE to confirm' }) confirm: string;
}

/** Own profile. Changing the login id (mobile/email) needs the current password. */
export class UpdateProfileDto {
  @IsOptional() @IsString() @Length(2, 100) name?: string;
  @IsOptional() @IsString() @Length(10, 20) mobile?: string;
  @IsOptional() @IsEmail() @MaxLength(200) email?: string;
  @IsOptional() @IsString() @Length(1, 128) currentPassword?: string;
}

export class ChangePasswordDto {
  @IsString() @Length(1, 128) currentPassword: string;
  @IsString() @Length(8, 128) newPassword: string;
}

const OTP = /^\d{6}$/;

export class VerifyEmailDto {
  @IsEmail() @MaxLength(200) email: string;
  @Matches(OTP, { message: 'Enter the 6-digit code' }) code: string;
  @IsOptional() @IsBoolean() keepSignedIn?: boolean;
}

export class EmailOnlyDto {
  @IsEmail() @MaxLength(200) email: string;
}

export class ForgotPasswordDto {
  /** Mobile number or email. */
  @IsString() @Length(3, 200) identifier: string;
}

export class ResetPasswordDto {
  @IsString() @Length(3, 200) identifier: string;
  @Matches(OTP, { message: 'Enter the 6-digit code' }) code: string;
  @IsString() @Length(8, 128) newPassword: string;
}

export class CodeOnlyDto {
  @Matches(OTP, { message: 'Enter the 6-digit code' }) code: string;
}

export class ApplyDto {
  @IsUUID() organizationId: string;
  @IsOptional() @IsUUID() eventId?: string;
  @IsOptional() @IsString() @MaxLength(500) message?: string;
}
