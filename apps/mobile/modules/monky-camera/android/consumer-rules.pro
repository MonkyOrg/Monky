# ML Kit creates its registrars by name. Their own rule keeps the classes but, in R8's full
# mode, not the constructors, and without them the person model never loads.
-keepclassmembers class * implements com.google.firebase.components.ComponentRegistrar {
  public <init>();
}
