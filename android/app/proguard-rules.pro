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

# Retrofit finds a response's serializer from the generic type of a suspend method's continuation.
# When nothing reads a response, R8 would remove its class and leave that type as Object, and the call
# then fails before it is sent. Keep the app's serializable classes, renamed and optimized as usual.
-keep,allowobfuscation,allowoptimization @kotlinx.serialization.Serializable class app.kondis.**
