-keepattributes Signature, InnerClasses, EnclosingMethod
# Retrofit 3 ships the matching interface rules as consumer ProGuard rules.
# Keeping a second copy here breaks current R8 wildcard accounting.
-keep,allowoptimization,allowshrinking,allowobfuscation class kotlinx.serialization.**

# Tink (pulled in by androidx.security:security-crypto, used for SecureSessionStore) references
# these compile-only Error Prone annotations, which are never present or needed at runtime.
-dontwarn com.google.errorprone.annotations.CanIgnoreReturnValue
-dontwarn com.google.errorprone.annotations.CheckReturnValue
-dontwarn com.google.errorprone.annotations.Immutable
-dontwarn com.google.errorprone.annotations.RestrictedApi

# Failure reasons the app shows and logs name the exception's class (see app.kondis.data.Failures),
# so keep exception class names readable in release builds. Log.w and Log.e are not stripped:
# no rule here marks android.util.Log as side-effect free.
-keepnames class * extends java.lang.Throwable
